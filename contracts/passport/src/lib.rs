#![no_std]

mod groth16;
mod vk;

#[cfg(test)]
mod fixture;
#[cfg(test)]
mod test;

use groth16::{canonical_fr, Proof};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, BytesN, Env, Vec,
};

const BUMP: u32 = 120_960;
const MAX_AGE: u64 = 120;

#[contract]
pub struct Passport;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    BadProof = 2,
    StaleRoot = 3,
    BindingMismatch = 4,
    Expired = 5,
    Spent = 6,
    BadPublicInput = 7,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Issuer,
    Root,
    Nullifier(BytesN<32>),
}

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(BUMP / 2, BUMP);
}

fn field_from_u64(env: &Env, value: u64) -> BytesN<32> {
    let mut bytes = [0u8; 32];
    bytes[24..].copy_from_slice(&value.to_be_bytes());
    BytesN::from_array(env, &bytes)
}

#[contractimpl]
impl Passport {
    pub fn __constructor(env: Env, issuer: Address, root: BytesN<32>) -> Result<(), Error> {
        if env.storage().instance().has(&DataKey::Root) {
            return Err(Error::AlreadyInitialized);
        }
        env.storage().instance().set(&DataKey::Issuer, &issuer);
        env.storage().instance().set(&DataKey::Root, &root);
        bump(&env);
        Ok(())
    }

    pub fn set_root(env: Env, root: BytesN<32>) -> Result<(), Error> {
        bump(&env);
        let issuer: Address = env.storage().instance().get(&DataKey::Issuer).unwrap();
        issuer.require_auth();
        env.storage().instance().set(&DataKey::Root, &root);
        Ok(())
    }

    pub fn verify(
        env: Env,
        proof: Proof,
        nullifier: BytesN<32>,
        expiry: u64,
        policy: BytesN<32>,
        provider: BytesN<32>,
        request: BytesN<32>,
        now: u64,
    ) -> Result<(), Error> {
        bump(&env);
        let root: BytesN<32> = env.storage().instance().get(&DataKey::Root).unwrap();
        if env
            .storage()
            .persistent()
            .has(&DataKey::Nullifier(nullifier.clone()))
        {
            return Err(Error::Spent);
        }
        let ledger_now = env.ledger().timestamp();
        let delta = if ledger_now > now {
            ledger_now - now
        } else {
            now - ledger_now
        };
        if delta > MAX_AGE {
            return Err(Error::Expired);
        }
        if now > expiry || ledger_now > expiry {
            return Err(Error::Expired);
        }

        let mut pubs = Vec::new(&env);
        for bytes in [
            nullifier.clone(),
            field_from_u64(&env, expiry),
            root,
            policy,
            provider,
            request,
            field_from_u64(&env, now),
        ] {
            pubs.push_back(canonical_fr(&env, &bytes).ok_or(Error::BadPublicInput)?);
        }
        if !groth16::verify(&env, &proof, &pubs) {
            return Err(Error::BadProof);
        }
        env.storage()
            .persistent()
            .set(&DataKey::Nullifier(nullifier.clone()), &true);
        env.storage()
            .persistent()
            .extend_ttl(&DataKey::Nullifier(nullifier), BUMP / 2, BUMP);
        Ok(())
    }

    pub fn root(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::Root).unwrap()
    }
}
