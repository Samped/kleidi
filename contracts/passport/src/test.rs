#![cfg(test)]

use super::*;
use crate::fixture::*;
use soroban_sdk::crypto::bn254::{Bn254G1Affine, Bn254G2Affine};
use soroban_sdk::testutils::{Address as _, Ledger};

fn setup(now: u64) -> (Env, PassportClient<'static>) {
    let env = Env::default();
    env.ledger().with_mut(|l| l.timestamp = now);
    let issuer = Address::generate(&env);
    let root = BytesN::from_array(&env, &ROOT);
    let contract = env.register(Passport, (issuer, root.clone()));
    let client = PassportClient::new(&env, &contract);
    assert_eq!(client.root(), root);
    (env, client)
}

fn verify(env: &Env, client: &PassportClient, request: &[u8; 32]) -> Result<(), Error> {
    let proof = Proof {
        a: Bn254G1Affine::from_array(env, &FIXTURE_A),
        b: Bn254G2Affine::from_array(env, &FIXTURE_B),
        c: Bn254G1Affine::from_array(env, &FIXTURE_C),
    };
    let bytes = |value: &[u8; 32]| BytesN::from_array(env, value);
    match client.try_verify(
        &proof,
        &bytes(&NULLIFIER),
        &EXPIRY,
        &bytes(&POLICY),
        &bytes(&PROVIDER),
        &bytes(request),
        &NOW,
    ) {
        Ok(_) => Ok(()),
        Err(err) => Err(err.unwrap()),
    }
}

#[test]
fn accepts_a_real_proof_once() {
    let (env, client) = setup(NOW);
    assert_eq!(verify(&env, &client, &REQUEST), Ok(()));
    assert_eq!(verify(&env, &client, &REQUEST), Err(Error::Spent));
}

#[test]
fn rejects_a_proof_for_another_request() {
    let (env, client) = setup(NOW);
    assert_eq!(verify(&env, &client, &[2u8; 32]), Err(Error::BadProof));
}

#[test]
fn rejects_an_old_proof() {
    let (env, client) = setup(NOW + MAX_AGE + 1);
    assert_eq!(verify(&env, &client, &REQUEST), Err(Error::Expired));
}
