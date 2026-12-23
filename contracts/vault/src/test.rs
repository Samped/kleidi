#![cfg(test)]
extern crate std;

use super::*;
use crate::encoding::{intent_hash, intent_xdr, key_hash, owner_message, payment_message};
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

#[allow(dead_code)]
fn _unused() {
    let _ = sign_raw;
    let _ = format!("");
}
