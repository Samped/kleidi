#![cfg(test)]

extern crate std;

use super::*;
use crate::fixture::{FIXTURE_A, FIXTURE_B, FIXTURE_C, FIXTURE_PUBS};
use crate::poseidon::{field_from_label, hash2, hash3};
use soroban_sdk::testutils::Address as _;
use soroban_sdk::{token, Address, BytesN, Env, String};

#[test]
fn poseidon_matches_zero_hash_and_field_shift() {
    let env = Env::default();
    let zero = BytesN::from_array(&env, &[0u8; 32]);
    let hashed = hash2(&env, &zero, &zero);
    assert_eq!(
        hashed,
        BytesN::from_array(
            &env,
            &[
                0x20, 0x98, 0xf5, 0xfb, 0x9e, 0x23, 0x9e, 0xab, 0x3c, 0xea, 0xc3, 0xf2, 0x7b, 0x81,
                0xe4, 0x81, 0xdc, 0x31, 0x24, 0xd5, 0x5f, 0xfe, 0xd5, 0x23, 0xa8, 0x39, 0xee, 0x84,
                0x46, 0xb6, 0x48, 0x64
            ]
        )
    );

    let label = String::from_str(&env, "GTEST");
    let field = field_from_label(&env, &label.to_bytes());
    assert_eq!(
        field,
        BytesN::from_array(
            &env,
            &[
                0x04, 0xdb, 0xfa, 0x7c, 0x1f, 0x52, 0xeb, 0x08, 0x3c, 0xb2, 0xc2, 0xd8, 0x13, 0x69,
                0x96, 0xda, 0x00, 0x65, 0x17, 0x57, 0x81, 0x3c, 0xa5, 0x43, 0xb6, 0xa3, 0xc9, 0xdf,
                0x18, 0xad, 0x19, 0x67
            ]
        )
    );
}

#[test]
fn hash3_is_deterministic() {
    let env = Env::default();
    let mut one = [0u8; 32];
    let mut two = [0u8; 32];
    let mut three = [0u8; 32];
    one[31] = 1;
    two[31] = 2;
    three[31] = 3;
    let a = BytesN::from_array(&env, &one);
    let b = BytesN::from_array(&env, &two);
    let c = BytesN::from_array(&env, &three);
    assert_eq!(
        hash3(&env, &a, &b, &c),
        BytesN::from_array(
            &env,
            &[
                0x0e, 0x77, 0x32, 0xd8, 0x9e, 0x69, 0x39, 0xc0, 0xff, 0x03, 0xd5, 0xe5, 0x8d, 0xab,
                0x63, 0x02, 0xf3, 0x23, 0x0e, 0x26, 0x9d, 0xc5, 0xb9, 0x68, 0xf7, 0x25, 0xdf, 0x34,
                0xab, 0x36, 0xd7, 0x32
            ]
        )
    );
}

#[test]
fn rejects_unknown_root_and_stranger() {
    let env = Env::default();
    env.mock_all_auths();
    let token_admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token_addr = token.address();
    let recipient = Address::generate(&env);
    let stranger = Address::generate(&env);
    let depositor = Address::generate(&env);
    let sac = token::StellarAssetClient::new(&env, &token_addr);
    sac.mint(&depositor, &1_000_000);

    let pool = env.register(Pool, (token_addr.clone(), 1_000_000i128, soroban_sdk::vec![&env, recipient.clone()]));
    let client = PoolClient::new(&env, &pool);
    let commitment = hash2(
        &env,
        &BytesN::from_array(&env, &[9u8; 32]),
        &BytesN::from_array(&env, &[8u8; 32]),
    );
    client.deposit(&depositor, &commitment);

    let proof = Proof {
        a: soroban_sdk::crypto::bn254::Bn254G1Affine::from_array(&env, &[0u8; 64]),
        b: soroban_sdk::crypto::bn254::Bn254G2Affine::from_array(&env, &[0u8; 128]),
        c: soroban_sdk::crypto::bn254::Bn254G1Affine::from_array(&env, &[0u8; 64]),
    };
    let unknown = BytesN::from_array(&env, &[7u8; 32]);
    let nullifier = BytesN::from_array(&env, &[6u8; 32]);
    let err = client.try_withdraw(&proof, &unknown, &nullifier, &recipient);
    assert!(err.is_err());
    let err = client.try_withdraw(&proof, &client.current_root(), &nullifier, &stranger);
    assert!(err.is_err());
}

#[test]
fn verifies_real_groth16_fixture() {
    let env = Env::default();
    let proof = Proof {
        a: soroban_sdk::crypto::bn254::Bn254G1Affine::from_array(&env, &FIXTURE_A),
        b: soroban_sdk::crypto::bn254::Bn254G2Affine::from_array(&env, &FIXTURE_B),
        c: soroban_sdk::crypto::bn254::Bn254G1Affine::from_array(&env, &FIXTURE_C),
    };
    let mut pubs = Vec::new(&env);
    for bytes in FIXTURE_PUBS {
        pubs.push_back(canonical_fr(&env, &BytesN::from_array(&env, &bytes)).unwrap());
    }
    assert!(groth16::verify(&env, &proof, &pubs));
}

#[test]
fn deposit_cost_does_not_grow_with_the_tree() {
    let env = Env::default();
    env.mock_all_auths();
    let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let depositor = Address::generate(&env);
    token::StellarAssetClient::new(&env, &token).mint(&depositor, &1_000);
    let recipients: Vec<Address> = Vec::new(&env);
    let pool = env.register(Pool, (token, 1i128, recipients));
    let client = PoolClient::new(&env, &pool);
    let mut reads = std::vec::Vec::new();
    for i in 0..12u8 {
        client.deposit(&depositor, &BytesN::from_array(&env, &[i; 32]));
        let used = env.cost_estimate().resources();
        reads.push(used.disk_read_entries + used.memory_read_entries);
    }
    assert_eq!(reads[1], reads[11]);
}
