#![cfg(test)]
extern crate std;

use super::*;
use crate::encoding::{
    deposit_intent_hash, intent_hash, intent_xdr, key_hash, owner_message, payment_message,
};
use ml_dsa::{ExpandedSigningKey, MlDsa65};
use soroban_sdk::auth::ContractContext;
use soroban_sdk::testutils::{Address as _, BytesN as _, Ledger};
use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{vec, Address, Bytes, BytesN, Env, IntoVal, String, Symbol, TryIntoVal};
use std::format;

fn signer(seed: u8) -> ExpandedSigningKey<MlDsa65> {
    ExpandedSigningKey::from_seed(&[seed; 32].into())
}

fn pk_bytes(env: &Env, signer: &ExpandedSigningKey<MlDsa65>) -> Bytes {
    Bytes::from_slice(env, &signer.verifying_key().encode())
}

fn pk_hash(env: &Env, signer: &ExpandedSigningKey<MlDsa65>) -> BytesN<32> {
    key_hash(env, &pk_bytes(env, signer))
}

fn sign_raw(signer: &ExpandedSigningKey<MlDsa65>, message: &BytesN<32>) -> Bytes {
    let sig = signer
        .sign_deterministic(message.to_array().as_slice(), b"")
        .unwrap();
    // env is not available here; filled by caller
    let _ = sig;
    Bytes::new(&Env::default())
}

fn sign_bytes(env: &Env, signer: &ExpandedSigningKey<MlDsa65>, message: &BytesN<32>) -> Bytes {
    let sig = signer
        .sign_deterministic(message.to_array().as_slice(), b"")
        .unwrap();
    Bytes::from_slice(env, &sig.encode())
}

struct Setup {
    env: Env,
    vault: Address,
    client: VaultClient<'static>,
    token: Address,
    recipient: Address,
    stranger: Address,
    lane0: ExpandedSigningKey<MlDsa65>,
    lane0_next: ExpandedSigningKey<MlDsa65>,
    owner: ExpandedSigningKey<MlDsa65>,
    g1: ExpandedSigningKey<MlDsa65>,
    g2: ExpandedSigningKey<MlDsa65>,
    g3: ExpandedSigningKey<MlDsa65>,
}

fn setup() -> Setup {
    let env = Env::default();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_700_000_000;
        l.sequence_number = 100;
    });
    let token = Address::generate(&env);
    let recipient = Address::generate(&env);
    let stranger = Address::generate(&env);
    let lane0 = signer(1);
    let lane0_next = signer(2);
    let owner = signer(10);
    let g1 = signer(21);
    let g2 = signer(22);
    let g3 = signer(23);
    let guardians = vec![
        &env,
        pk_hash(&env, &g1),
        pk_hash(&env, &g2),
        pk_hash(&env, &g3),
    ];
    let recipients = vec![&env, recipient.clone()];
    let vault = env.register(
        Vault,
        (
            token.clone(),
            pk_hash(&env, &lane0),
            pk_hash(&env, &owner),
            guardians,
            recipients,
            1_000i128,
            2_500i128,
            10u64,
        ),
    );
    let client = VaultClient::new(&env, &vault);
    // SAFETY: client borrows env which lives in Setup together with client.
    let client = unsafe { core::mem::transmute::<VaultClient<'_>, VaultClient<'static>>(client) };
    Setup {
        env,
        vault,
        client,
        token,
        recipient,
        stranger,
        lane0,
        lane0_next,
        owner,
        g1,
        g2,
        g3,
    }
}

fn transfer_context(s: &Setup, to: &Address, amount: i128) -> Context {
    Context::Contract(ContractContext {
        contract: s.token.clone(),
        fn_name: Symbol::new(&s.env, "transfer"),
        args: (s.vault.clone(), to.clone(), amount).into_val(&s.env),
    })
}

fn deposit_context(s: &Setup, pool: &Address, commitment: &BytesN<32>) -> Context {
    Context::Contract(ContractContext {
        contract: pool.clone(),
        fn_name: Symbol::new(&s.env, "deposit"),
        args: (s.vault.clone(), commitment.clone()).into_val(&s.env),
    })
}

fn set_pool(s: &Setup, pool: &Address, denomination: i128) {
    let mut extra = Bytes::new(&s.env);
    extra.append(&pool.clone().to_string().to_bytes());
    extra.extend_from_array(&denomination.to_be_bytes());
    let msg = owner_message(
        &s.env,
        &s.vault,
        b"kleidi-pool",
        s.client.status().owner_nonce,
        Some(&extra),
    );
    s.client.set_pool(
        pool,
        &denomination,
        &pk_bytes(&s.env, &s.owner),
        &sign_bytes(&s.env, &s.owner, &msg),
    );
}

fn make_deposit_sig(
    s: &Setup,
    pool: &Address,
    commitment: &BytesN<32>,
    next: &ExpandedSigningKey<MlDsa65>,
    payload: &BytesN<32>,
) -> Signature {
    let intent = deposit_intent_hash(&s.env, pool, &s.vault, commitment);
    let next_hash = pk_hash(&s.env, next);
    let message = payment_message(
        &s.env,
        &s.vault,
        0,
        0,
        payload,
        &next_hash,
        &intent,
    );
    Signature {
        intent_hash: intent,
        lane_id: 0,
        next_key_hash: next_hash,
        public_key: pk_bytes(&s.env, &s.lane0),
        sig: sign_bytes(&s.env, &s.lane0, &message),
        signature_payload: payload.clone(),
    }
}

fn make_payment_sig(
    s: &Setup,
    signer: &ExpandedSigningKey<MlDsa65>,
    next: &ExpandedSigningKey<MlDsa65>,
    payload: &BytesN<32>,
    to: &Address,
    amount: i128,
    lane_id: u32,
    step: u64,
) -> Signature {
    let intent = intent_hash(&s.env, &s.token, &s.vault, to, amount);
    let next_hash = pk_hash(&s.env, next);
    let message = payment_message(
        &s.env,
        &s.vault,
        lane_id,
        step,
        payload,
        &next_hash,
        &intent,
    );
    Signature {
        intent_hash: intent,
        lane_id,
        next_key_hash: next_hash,
        public_key: pk_bytes(&s.env, signer),
        sig: sign_bytes(&s.env, signer, &message),
        signature_payload: payload.clone(),
    }
}

fn check(
    s: &Setup,
    sig: Signature,
    contexts: soroban_sdk::Vec<Context>,
) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
    let payload = sig.signature_payload.clone();
    s.env.try_invoke_contract_check_auth::<Error>(
        &s.vault,
        &payload,
        sig.into_val(&s.env),
        &contexts,
    )
}

#[test]
fn encoding_intent_and_message_are_stable() {
    let env = Env::default();
    env.ledger().with_mut(|l| {
        l.network_id = [
            0xce, 0xe0, 0x30, 0x2d, 0x59, 0x84, 0x4d, 0x32, 0xbd, 0xca, 0x91, 0x5c, 0x82, 0x03,
            0xdd, 0x44, 0xb3, 0x3f, 0xbb, 0x7e, 0xdc, 0x19, 0x05, 0x1e, 0xa3, 0x7a, 0xbe, 0xdf,
            0x28, 0xec, 0xd4, 0x72,
        ];
    });
    let token = Address::from_string(&String::from_str(
        &env,
        "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    ));
    let vault = Address::from_string(&String::from_str(
        &env,
        "CDVED5G5JRQXOOUEYLQIUQX3SFM4NY7YGKADMXZELAUJN7IDK4WI6VPU",
    ));
    let to = Address::from_string(&String::from_str(
        &env,
        "GAY5RGMJ7DYSEJ2LU6TIB3G7CRQJBPLH4QTS5VMGTI6SV6X3C6XJ3AZK",
    ));
    let intent = intent_hash(&env, &token, &vault, &to, 10_000_000);
    let payload = BytesN::from_array(&env, &[0x11; 32]);
    let next = BytesN::from_array(&env, &[0x22; 32]);
    let message = payment_message(&env, &vault, 0, 0, &payload, &next, &intent);
    let xdr = intent_xdr(&env, &token, &vault, &to, 10_000_000);
    let mut xdr_bytes = std::vec![0u8; xdr.len() as usize];
    xdr.copy_into_slice(&mut xdr_bytes);
    std::println!("INTENT_XDR={}", hex::encode(xdr_bytes));
    std::println!("INTENT_HASH={}", hex::encode(intent.to_array()));
    std::println!("PAYMENT_MESSAGE={}", hex::encode(message.to_array()));
    assert_eq!(
        hex::encode(intent.to_array()),
        "75b0be6e53a55d810d2e67d23a78c661ae5ac55f80bce7746938687df38f79bc"
    );
    assert_eq!(
        hex::encode(message.to_array()),
        "b0e563450523bd1bdbe5970f15625a8608fa7062e5365140a866aa8a3f7c7b83"
    );
}

#[test]
fn recovery_and_policy_extras_match_typescript() {
    let env = Env::default();
    let hashes = vec![
        &env,
        BytesN::from_array(&env, &[0x11; 32]),
        BytesN::from_array(&env, &[0x22; 32]),
    ];
    let mut recovery = [0u8; 32];
    crate::hashes_extra(&env, &hashes).copy_into_slice(&mut recovery);
    assert_eq!(hex::encode(recovery), "35904f082b1e17b8ce2a15ec77f682d62db3767cf216393805d75599ceb17d45");

    let address = |text: &str| Address::from_string(&String::from_str(&env, text));
    let policy = Policy {
        recipients: vec![
            &env,
            address("GAY5RGMJ7DYSEJ2LU6TIB3G7CRQJBPLH4QTS5VMGTI6SV6X3C6XJ3AZK"),
            address("CDVED5G5JRQXOOUEYLQIUQX3SFM4NY7YGKADMXZELAUJN7IDK4WI6VPU"),
        ],
        max_payment: 50_000_000,
        daily_limit: 200_000_000,
    };
    let extra = env.crypto().sha256(&policy.to_xdr(&env));
    assert_eq!(hex::encode(extra.to_array()), "050c00c55d7edd743a1ed5e8ea05185660ea067989e50e6ceb99a8c73bc37c8f");
}

#[test]
fn rotation_new_key_works_old_key_fails() {
    let s = setup();
    let payload = BytesN::random(&s.env);
    let sig = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload, &s.recipient, 100, 0, 0);
    check(&s, sig, vec![&s.env, transfer_context(&s, &s.recipient, 100)]).unwrap();
    assert_eq!(s.client.lane(&0).step, 1);

    let payload2 = BytesN::random(&s.env);
    let old = make_payment_sig(&s, &s.lane0, &signer(3), &payload2, &s.recipient, 100, 0, 1);
    assert!(check(&s, old, vec![&s.env, transfer_context(&s, &s.recipient, 100)]).is_err());

    let next2 = signer(3);
    let payload3 = BytesN::random(&s.env);
    let fresh = make_payment_sig(&s, &s.lane0_next, &next2, &payload3, &s.recipient, 100, 0, 1);
    check(
        &s,
        fresh,
        vec![&s.env, transfer_context(&s, &s.recipient, 100)],
    )
    .unwrap();
    assert_eq!(s.client.lane(&0).step, 2);
}

#[test]
fn rejects_wrong_key_stranger_limit_approve_and_two_contexts() {
    let s = setup();
    let before = s.client.status();

    let payload = BytesN::random(&s.env);
    let wrong = make_payment_sig(&s, &signer(99), &s.lane0_next, &payload, &s.recipient, 100, 0, 0);
    assert!(check(&s, wrong, vec![&s.env, transfer_context(&s, &s.recipient, 100)]).is_err());

    let payload = BytesN::random(&s.env);
    let stranger = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload, &s.stranger, 100, 0, 0);
    assert_eq!(
        check(
            &s,
            stranger,
            vec![&s.env, transfer_context(&s, &s.stranger, 100)]
        ),
        Err(Ok(Error::RecipientNotAllowed))
    );

    let payload = BytesN::random(&s.env);
    let over = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload, &s.recipient, 1_001, 0, 0);
    assert_eq!(
        check(
            &s,
            over,
            vec![&s.env, transfer_context(&s, &s.recipient, 1_001)]
        ),
        Err(Ok(Error::LimitExceeded))
    );

    let payload = BytesN::random(&s.env);
    let approve_sig = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload, &s.recipient, 100, 0, 0);
    let approve = Context::Contract(ContractContext {
        contract: s.token.clone(),
        fn_name: Symbol::new(&s.env, "approve"),
        args: (s.vault.clone(), s.recipient.clone(), 100i128).into_val(&s.env),
    });
    assert_eq!(
        check(&s, approve_sig, vec![&s.env, approve]),
        Err(Ok(Error::BadContext))
    );

    let payload = BytesN::random(&s.env);
    let two = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload, &s.recipient, 100, 0, 0);
    assert_eq!(
        check(
            &s,
            two,
            vec![
                &s.env,
                transfer_context(&s, &s.recipient, 100),
                transfer_context(&s, &s.recipient, 100)
            ]
        ),
        Err(Ok(Error::BadContext))
    );

    let after = s.client.status();
    assert_eq!(before.lane0_step, after.lane0_step);
    assert_eq!(before.lane0_key_hash, after.lane0_key_hash);
}

#[test]
fn daily_limit_and_altered_intent_fail_without_state_change() {
    let s = setup();
    for i in 0..2 {
        let payload = BytesN::random(&s.env);
        let current = if i == 0 { signer(1) } else { signer(2) };
        let next = signer(2 + i);
        let sig = make_payment_sig(&s, &current, &next, &payload, &s.recipient, 1_000, 0, i as u64);
        check(
            &s,
            sig,
            vec![&s.env, transfer_context(&s, &s.recipient, 1_000)],
        )
        .unwrap();
    }
    let before = s.client.status();
    let payload = BytesN::random(&s.env);
    let over = make_payment_sig(&s, &signer(3), &signer(5), &payload, &s.recipient, 600, 0, 2);
    assert_eq!(
        check(
            &s,
            over,
            vec![&s.env, transfer_context(&s, &s.recipient, 600)]
        ),
        Err(Ok(Error::DailyLimitExceeded))
    );

    let payload = BytesN::random(&s.env);
    let mut altered = make_payment_sig(&s, &signer(3), &signer(5), &payload, &s.recipient, 100, 0, 2);
    altered.intent_hash = BytesN::from_array(&s.env, &[9u8; 32]);
    assert!(check(
        &s,
        altered,
        vec![&s.env, transfer_context(&s, &s.recipient, 100)]
    )
    .is_err());

    let after = s.client.status();
    assert_eq!(before.lane0_step, after.lane0_step);
}

#[test]
fn replayed_signature_and_altered_payload_fail() {
    let s = setup();
    let payload = BytesN::random(&s.env);
    let sig = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload, &s.recipient, 100, 0, 0);
    check(
        &s,
        sig.clone(),
        vec![&s.env, transfer_context(&s, &s.recipient, 100)],
    )
    .unwrap();
    let before = s.client.status();
    assert!(check(
        &s,
        sig,
        vec![&s.env, transfer_context(&s, &s.recipient, 100)]
    )
    .is_err());

    let payload2 = BytesN::random(&s.env);
    let mut altered = make_payment_sig(&s, &s.lane0_next, &signer(3), &payload2, &s.recipient, 100, 0, 1);
    altered.signature_payload = BytesN::from_array(&s.env, &[7u8; 32]);
    assert!(s
        .env
        .try_invoke_contract_check_auth::<Error>(
            &s.vault,
            &payload2,
            altered.into_val(&s.env),
            &vec![&s.env, transfer_context(&s, &s.recipient, 100)],
        )
        .is_err());
    let after = s.client.status();
    assert_eq!(before.lane0_step, after.lane0_step);
}

#[test]
fn repeated_next_key_is_rejected() {
    let s = setup();
    let payload = BytesN::random(&s.env);
    let sig = make_payment_sig(&s, &s.lane0, &s.lane0, &payload, &s.recipient, 100, 0, 0);
    assert_eq!(
        check(&s, sig, vec![&s.env, transfer_context(&s, &s.recipient, 100)]),
        Err(Ok(Error::BadNextKey))
    );
}

#[test]
fn conflict_freeze_recovery_and_old_key_report() {
    let s = setup();
    let payload = BytesN::random(&s.env);
    let honest = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload, &s.recipient, 100, 0, 0);

    // Retry of the same payment is not a conflict.
    let retry = honest.clone();
    assert_eq!(s.client.report(&0, &0, &honest, &retry), false);
    assert_eq!(s.client.status().frozen, false);

    let payload_b = BytesN::random(&s.env);
    let conflict = make_payment_sig(&s, &s.lane0, &signer(7), &payload_b, &s.recipient, 200, 0, 0);
    assert_eq!(s.client.report(&0, &0, &honest, &conflict), true);
    assert_eq!(s.client.status().frozen, true);

    let payload_pay = BytesN::random(&s.env);
    let frozen_pay = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload_pay, &s.recipient, 100, 0, 0);
    assert_eq!(
        check(
            &s,
            frozen_pay,
            vec![&s.env, transfer_context(&s, &s.recipient, 100)]
        ),
        Err(Ok(Error::Frozen))
    );

    // One guardian is not enough.
    let new_key = pk_hash(&s.env, &signer(30));
    let hashes = vec![&s.env, new_key.clone()];
    let extra = s.env.crypto().sha256(&hashes.clone().to_xdr(&s.env));
    let recover_msg = owner_message(
        &s.env,
        &s.vault,
        b"kleidi-recover",
        0,
        Some(&extra.into()),
    );
    let one = vec![
        &s.env,
        GuardianSig {
            public_key: pk_bytes(&s.env, &s.g1),
            sig: sign_bytes(&s.env, &s.g1, &recover_msg),
        },
    ];
    assert!(s.client.try_propose(&new_key, &one).is_err());

    let two = vec![
        &s.env,
        GuardianSig {
            public_key: pk_bytes(&s.env, &s.g1),
            sig: sign_bytes(&s.env, &s.g1, &recover_msg),
        },
        GuardianSig {
            public_key: pk_bytes(&s.env, &s.g2),
            sig: sign_bytes(&s.env, &s.g2, &recover_msg),
        },
    ];
    s.client.propose(&new_key, &two);
    assert_eq!(
        s.client.try_execute(),
        Err(Ok(Error::DelayPending))
    );

    s.env.ledger().with_mut(|l| l.timestamp += 11);
    s.client.execute();
    assert_eq!(s.client.status().frozen, false);
    assert_eq!(s.client.lane(&0).key_hash, new_key);

    // After a successful payment, an old-key conflict report must not freeze.
    let recovered = signer(30);
    let next = signer(31);
    let payload = BytesN::random(&s.env);
    let pay = make_payment_sig(&s, &recovered, &next, &payload, &s.recipient, 100, 0, 1);
    check(&s, pay, vec![&s.env, transfer_context(&s, &s.recipient, 100)]).unwrap();

    let old_a = make_payment_sig(&s, &s.lane0, &s.lane0_next, &BytesN::random(&s.env), &s.recipient, 100, 0, 0);
    let old_b = make_payment_sig(&s, &s.lane0, &signer(8), &BytesN::random(&s.env), &s.recipient, 50, 0, 0);
    assert_eq!(s.client.report(&0, &0, &old_a, &old_b), false);
    assert_eq!(s.client.status().frozen, false);
}

#[test]
fn recovery_installs_a_new_key_for_every_lane() {
    let s = setup();
    let lane1 = signer(40);
    let extra = {
        let mut extra = Bytes::new(&s.env);
        extra.extend_from_array(&1u32.to_be_bytes());
        extra.append(&Bytes::from(pk_hash(&s.env, &lane1)));
        extra.extend_from_array(&2_500i128.to_be_bytes());
        extra
    };
    let msg = owner_message(&s.env, &s.vault, b"kleidi-lane", 0, Some(&extra));
    s.client.add_lane(
        &1,
        &pk_hash(&s.env, &lane1),
        &2_500i128,
        &pk_bytes(&s.env, &s.owner),
        &sign_bytes(&s.env, &s.owner, &msg),
    );

    let hashes = vec![
        &s.env,
        pk_hash(&s.env, &signer(50)),
        pk_hash(&s.env, &signer(51)),
    ];
    let recover_extra = s.env.crypto().sha256(&hashes.clone().to_xdr(&s.env));
    let recover_msg = owner_message(&s.env, &s.vault, b"kleidi-recover", 0, Some(&recover_extra.into()));
    let two = vec![
        &s.env,
        GuardianSig {
            public_key: pk_bytes(&s.env, &s.g1),
            sig: sign_bytes(&s.env, &s.g1, &recover_msg),
        },
        GuardianSig {
            public_key: pk_bytes(&s.env, &s.g2),
            sig: sign_bytes(&s.env, &s.g2, &recover_msg),
        },
    ];
    assert!(s.client.try_propose(&pk_hash(&s.env, &signer(50)), &two).is_err());
    s.client.propose_lanes(&hashes, &two);
    s.env.ledger().with_mut(|l| l.timestamp += 11);
    s.client.execute();
    assert_eq!(s.client.lane(&0).key_hash, pk_hash(&s.env, &signer(50)));
    assert_eq!(s.client.lane(&1).key_hash, pk_hash(&s.env, &signer(51)));
    assert_eq!(s.client.status().frozen, false);
}

fn guardian_pair(s: &Setup, message: &BytesN<32>) -> soroban_sdk::Vec<GuardianSig> {
    vec![
        &s.env,
        GuardianSig {
            public_key: pk_bytes(&s.env, &s.g1),
            sig: sign_bytes(&s.env, &s.g1, message),
        },
        GuardianSig {
            public_key: pk_bytes(&s.env, &s.g2),
            sig: sign_bytes(&s.env, &s.g2, message),
        },
    ]
}

fn propose_one(s: &Setup, new_key: BytesN<32>) {
    let hashes = vec![&s.env, new_key.clone()];
    let extra = s.env.crypto().sha256(&hashes.clone().to_xdr(&s.env));
    let recover_msg = owner_message(
        &s.env,
        &s.vault,
        b"kleidi-recover",
        s.client.status().recovery_nonce,
        Some(&extra.into()),
    );
    s.client.propose(&new_key, &guardian_pair(s, &recover_msg));
}

fn cancel_as_owner(s: &Setup) {
    let nonce = s.client.status().recovery_nonce;
    let msg = owner_message(&s.env, &s.vault, b"kleidi-cancel", nonce, None);
    s.client.cancel_recovery(
        &pk_bytes(&s.env, &s.owner),
        &sign_bytes(&s.env, &s.owner, &msg),
    );
}

#[test]
fn cancel_recovery_restores_prior_freeze() {
    let s = setup();
    propose_one(&s, pk_hash(&s.env, &signer(30)));
    assert_eq!(s.client.status().frozen, true);
    cancel_as_owner(&s);
    assert_eq!(s.client.status().frozen, false);

    let freeze_msg = owner_message(
        &s.env,
        &s.vault,
        b"kleidi-freeze",
        s.client.status().owner_nonce,
        None,
    );
    s.client.freeze(
        &pk_bytes(&s.env, &s.owner),
        &sign_bytes(&s.env, &s.owner, &freeze_msg),
        &false,
    );
    assert_eq!(s.client.status().frozen, true);
    propose_one(&s, pk_hash(&s.env, &signer(31)));
    cancel_as_owner(&s);
    assert_eq!(s.client.status().frozen, true);
}

#[test]
fn freeze_during_recovery_survives_cancel() {
    let s = setup();
    propose_one(&s, pk_hash(&s.env, &signer(32)));
    let freeze_msg = owner_message(
        &s.env,
        &s.vault,
        b"kleidi-freeze",
        s.client.status().owner_nonce,
        None,
    );
    s.client.freeze(
        &pk_bytes(&s.env, &s.owner),
        &sign_bytes(&s.env, &s.owner, &freeze_msg),
        &false,
    );
    cancel_as_owner(&s);
    assert_eq!(s.client.status().frozen, true);
}

#[test]
fn vault_can_authorize_pool_deposit() {
    let s = setup();
    let pool = Address::generate(&s.env);
    let extra = {
        let mut extra = Bytes::new(&s.env);
        extra.append(&Bytes::from(pk_hash(&s.env, &s.lane0)));
        extra
    };
    let _ = extra;
    let policy_msg = {
        let recipients = vec![&s.env, s.recipient.clone(), pool.clone()];
        let policy = Policy {
            recipients,
            max_payment: 1_000,
            daily_limit: 2_500,
        };
        let extra = s.env.crypto().sha256(&policy.clone().to_xdr(&s.env));
        let msg = owner_message(
            &s.env,
            &s.vault,
            b"kleidi-policy",
            s.client.status().owner_nonce,
            Some(&extra.into()),
        );
        s.client.set_policy(
            &policy,
            &pk_bytes(&s.env, &s.owner),
            &sign_bytes(&s.env, &s.owner, &msg),
        );
    };
    let _ = policy_msg;
    set_pool(&s, &pool, 100);
    let commitment = BytesN::from_array(&s.env, &[7u8; 32]);
    let payload = BytesN::random(&s.env);
    let sig = make_deposit_sig(&s, &pool, &commitment, &s.lane0_next, &payload);
    check(
        &s,
        sig,
        vec![
            &s.env,
            deposit_context(&s, &pool, &commitment),
            transfer_context(&s, &pool, 100),
        ],
    )
    .unwrap();
    assert_eq!(s.client.lane(&0).step, 1);

    let payload = BytesN::random(&s.env);
    let transfer_only = make_payment_sig(&s, &s.lane0_next, &signer(3), &payload, &pool, 100, 0, 1);
    assert_eq!(
        check(&s, transfer_only, vec![&s.env, transfer_context(&s, &pool, 100)]),
        Err(Ok(Error::BadContext))
    );
}

#[test]
fn two_lanes_share_daily_limit() {
    let s = setup();
    let lane1 = signer(40);
    let extra = {
        let mut extra = Bytes::new(&s.env);
        extra.extend_from_array(&1u32.to_be_bytes());
        extra.append(&Bytes::from(pk_hash(&s.env, &lane1)));
        extra.extend_from_array(&2_500i128.to_be_bytes());
        extra
    };
    let msg = owner_message(&s.env, &s.vault, b"kleidi-lane", 0, Some(&extra));
    s.client.add_lane(
        &1,
        &pk_hash(&s.env, &lane1),
        &2_500i128,
        &pk_bytes(&s.env, &s.owner),
        &sign_bytes(&s.env, &s.owner, &msg),
    );

    let p0 = BytesN::random(&s.env);
    let sig0 = make_payment_sig(&s, &s.lane0, &s.lane0_next, &p0, &s.recipient, 1_000, 0, 0);
    check(&s, sig0, vec![&s.env, transfer_context(&s, &s.recipient, 1_000)]).unwrap();

    let p1 = BytesN::random(&s.env);
    let sig1 = make_payment_sig(&s, &lane1, &signer(41), &p1, &s.recipient, 1_000, 1, 0);
    check(&s, sig1, vec![&s.env, transfer_context(&s, &s.recipient, 1_000)]).unwrap();

    let p2 = BytesN::random(&s.env);
    let over = make_payment_sig(&s, &signer(2), &signer(4), &p2, &s.recipient, 600, 0, 1);
    assert_eq!(
        check(
            &s,
            over,
            vec![&s.env, transfer_context(&s, &s.recipient, 600)]
        ),
        Err(Ok(Error::DailyLimitExceeded))
    );
}

#[test]
fn recovery_cannot_overwrite_and_freeze_during_delay_survives_execute() {
    let s = setup();
    propose_one(&s, pk_hash(&s.env, &signer(30)));
    assert!(s.client.try_propose(&pk_hash(&s.env, &signer(31)), &guardian_pair(
        &s,
        &owner_message(
            &s.env,
            &s.vault,
            b"kleidi-recover",
            s.client.status().recovery_nonce,
            Some(
                &s.env
                    .crypto()
                    .sha256(&vec![&s.env, pk_hash(&s.env, &signer(31))].to_xdr(&s.env))
                    .into(),
            ),
        ),
    )).is_err());

    let freeze_msg = owner_message(
        &s.env,
        &s.vault,
        b"kleidi-freeze",
        s.client.status().owner_nonce,
        None,
    );
    s.client.freeze(
        &pk_bytes(&s.env, &s.owner),
        &sign_bytes(&s.env, &s.owner, &freeze_msg),
        &false,
    );
    s.env.ledger().with_mut(|l| l.timestamp += 11);
    s.client.execute();
    assert_eq!(s.client.status().frozen, true);

    let unfreeze_msg = owner_message(
        &s.env,
        &s.vault,
        b"kleidi-unfreeze",
        s.client.status().owner_nonce,
        None,
    );
    s.client.unfreeze(
        &pk_bytes(&s.env, &s.owner),
        &sign_bytes(&s.env, &s.owner, &unfreeze_msg),
    );
    assert_eq!(s.client.status().frozen, false);
}

#[test]
fn lane_spend_resets_on_the_next_day() {
    let s = setup();
    let payload = BytesN::random(&s.env);
    let pay = make_payment_sig(&s, &s.lane0, &s.lane0_next, &payload, &s.recipient, 100, 0, 0);
    check(&s, pay, vec![&s.env, transfer_context(&s, &s.recipient, 100)]).unwrap();
    assert_eq!(s.client.lane(&0).spent, 100);

    s.env.ledger().with_mut(|l| l.timestamp += 86_400);
    let next = signer(3);
    let payload2 = BytesN::random(&s.env);
    let pay2 = make_payment_sig(&s, &s.lane0_next, &next, &payload2, &s.recipient, 100, 0, 1);
    check(&s, pay2, vec![&s.env, transfer_context(&s, &s.recipient, 100)]).unwrap();
    assert_eq!(s.client.lane(&0).spent, 100);
}

#[allow(dead_code)]
fn _unused() {
    let _ = sign_raw;
    let _ = format!("");
}

/// Every payment must read the same number of ledger entries, however old the lane is.
/// Testnet allows 400 entries per transaction.
#[test]
fn payment_cost_does_not_grow_with_history() {
    let reads = |history: u64| {
        let s = setup();
        let mut lane = s.client.lane(&0);
        let current = lane.key_hash.clone();
        // One transaction can write at most 200 entries, so fill the history in batches.
        for start in (0..history).step_by(100) {
            s.env.as_contract(&s.vault, || {
                for step in start..history.min(start + 100) {
                    let mut hash = [0xab; 32];
                    hash[..8].copy_from_slice(&step.to_be_bytes());
                    lane.key_hash = BytesN::from_array(&s.env, &hash);
                    lane.step = step;
                    record_key(&s.env, 0, lane.step, &lane.key_hash);
                }
            });
        }
        lane.key_hash = current;
        lane.step = history;
        s.env.as_contract(&s.vault, || put_lane(&s.env, 0, &lane));
        let payload = BytesN::random(&s.env);
        let next = signer(40);
        let sig = make_payment_sig(&s, &s.lane0, &next, &payload, &s.recipient, 100, 0, history);
        check(&s, sig, vec![&s.env, transfer_context(&s, &s.recipient, 100)]).unwrap();
        let payment = s.env.cost_estimate().resources();
        assert_eq!(s.client.status().lane0_step, history + 1);
        let status = s.env.cost_estimate().resources();
        propose_one(&s, pk_hash(&s.env, &signer(41)));
        s.env.ledger().with_mut(|l| l.timestamp += 1_000_000);
        s.client.execute();
        let recovery = s.env.cost_estimate().resources();
        [payment, status, recovery].map(|r| r.disk_read_entries + r.memory_read_entries)
    };
    let fresh = reads(1);
    assert_eq!(fresh, reads(1_000));
    assert!(fresh.iter().all(|count| *count < 10), "{:?}", fresh);
}

#[test]
fn spending_window_covers_a_day_and_survives_packing() {
    let s = setup();
    let spend = |amount: i128| s.env.as_contract(&s.vault, || add_spend(&s.env, amount));
    let spent = || s.env.as_contract(&s.vault, || rolling_spend(&s.env));
    let wait = |hours: u64| s.env.ledger().with_mut(|l| l.timestamp += hours * 3600);
    assert_eq!(spent(), 0);
    let big = i128::MAX / 4;
    spend(big);
    spend(7);
    wait(1);
    spend(5);
    assert_eq!(spent(), big + 12);
    wait(23);
    assert_eq!(spent(), big + 12, "still inside the window");
    wait(1);
    assert_eq!(spent(), 5, "the first hour left the window");
    // The slot of the first hour is reused, not added to.
    spend(3);
    assert_eq!(spent(), 8);
    wait(1_000);
    assert_eq!(spent(), 0);
}

/// Pay once on a lane and move it to the next key.
fn pay_with(s: &Setup, key: &ExpandedSigningKey<MlDsa65>, next: &ExpandedSigningKey<MlDsa65>, lane: u32, step: u64) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
    let sig = make_payment_sig(s, key, next, &BytesN::random(&s.env), &s.recipient, 1, lane, step);
    check(s, sig, vec![&s.env, transfer_context(s, &s.recipient, 1)])
}

fn add_lane_with(s: &Setup, lane: u32, key: &ExpandedSigningKey<MlDsa65>, nonce: u64) -> bool {
    let mut extra = Bytes::new(&s.env);
    extra.extend_from_array(&lane.to_be_bytes());
    extra.append(&Bytes::from(pk_hash(&s.env, key)));
    extra.extend_from_array(&500i128.to_be_bytes());
    let msg = owner_message(&s.env, &s.vault, b"kleidi-lane", nonce, Some(&extra));
    s.client
        .try_add_lane(&lane, &pk_hash(&s.env, key), &500i128, &pk_bytes(&s.env, &s.owner), &sign_bytes(&s.env, &s.owner, &msg))
        .is_ok()
}

#[test]
fn a_used_key_never_works_again() {
    let s = setup();
    assert!(add_lane_with(&s, 1, &signer(60), 0));
    pay_with(&s, &s.lane0, &signer(50), 0, 0).unwrap();
    let used = pk_hash(&s.env, &s.lane0);

    // Right after the payment, after its record is made, after later payments, and years later.
    for round in 0..4u64 {
        let step = s.client.lane(&0).step;
        let current = signer(49 + step as u8);
        assert!(pay_with(&s, &s.lane0, &signer(90), 0, step).is_err(), "it cannot sign, round {round}");
        assert_eq!(pay_with(&s, &current, &s.lane0, 0, step), Err(Ok(Error::BadNextKey)), "nor be the next key");
        assert_eq!(pay_with(&s, &signer(60), &s.lane0, 1, 0), Err(Ok(Error::BadNextKey)), "nor on another lane");
        assert!(!add_lane_with(&s, 2, &s.lane0, 1), "nor on a new lane");
        s.env.as_contract(&s.vault, || {
            assert_eq!(old_key(&s.env, &used), Some((0, 0)));
            assert!(install_recovery_keys(&s.env, &vec![&s.env, used.clone(), pk_hash(&s.env, &signer(91))]).is_err(), "nor by recovery");
        });
        match round {
            0 => {
                assert_eq!(s.client.record_used_key(&0), true);
                assert_eq!(s.client.record_used_key(&0), false);
            }
            1 => {
                pay_with(&s, &current, &signer(50 + step as u8), 0, step).unwrap();
                pay_with(&s, &signer(50 + step as u8), &signer(51 + step as u8), 0, step + 1).unwrap();
            }
            // Long past the life of any storage that nobody renews.
            _ => s.env.ledger().with_mut(|l| {
                l.timestamp += 10 * 365 * 86_400;
                l.sequence_number += 5_000_000;
            }),
        }
    }
    // The key in between was recorded by the payment after it.
    s.env.as_contract(&s.vault, || {
        assert_eq!(old_key(&s.env, &pk_hash(&s.env, &signer(50))), Some((0, 1)));
        assert_eq!(old_key(&s.env, &pk_hash(&s.env, &signer(51))), Some((0, 2)));
        assert!(!known_key(&s.env, &pk_hash(&s.env, &signer(99))));
    });
}

#[test]
fn two_lanes_never_share_a_key() {
    let s = setup();
    assert!(!add_lane_with(&s, 1, &s.lane0, 0));
    assert!(add_lane_with(&s, 1, &signer(60), 0));
    assert_eq!(pay_with(&s, &s.lane0, &signer(60), 0, 0), Err(Ok(Error::BadNextKey)));
    s.env.as_contract(&s.vault, || {
        let same = pk_hash(&s.env, &signer(61));
        assert_eq!(install_recovery_keys(&s.env, &vec![&s.env, same.clone(), same]), Err(Error::BadNextKey));
    });
}

#[test]
fn recovery_records_the_last_key_too() {
    let s = setup();
    pay_with(&s, &s.lane0, &signer(50), 0, 0).unwrap();
    s.env.as_contract(&s.vault, || {
        install_recovery_keys(&s.env, &vec![&s.env, pk_hash(&s.env, &signer(70))]).unwrap();
        assert_eq!(old_key(&s.env, &pk_hash(&s.env, &s.lane0)), Some((0, 0)));
        assert_eq!(old_key(&s.env, &pk_hash(&s.env, &signer(50))), Some((0, 1)));
    });
}
