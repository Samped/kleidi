#![no_std]

mod groth16;
mod poseidon;
mod poseidon_constants;
mod vk;

#[cfg(test)]
mod fixture;
#[cfg(test)]
mod test;

use groth16::{canonical_fr, Proof};
use poseidon::{field_from_label, hash2};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token, Address, BytesN, Env, Vec,
};

const LEVELS: u32 = 8;
const ROOT_HISTORY: u32 = 32;
const BUMP: u32 = 120_960;

#[contract]
pub struct Pool;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    BadAmount = 2,
    TreeFull = 3,
    UnknownRoot = 4,
    Spent = 5,
    BadProof = 6,
    RecipientNotAllowed = 7,
    BadPublicInput = 8,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Token,
    Denomination,
    Recipients,
    NextIndex,
    Filled(u32),
    Zero(u32),
    Root(u32),
    RootCursor,
    CurrentRoot,
    Nullifier(BytesN<32>),
    Leaf(u32),
    DepositCount,
    WithdrawCount,
}

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(BUMP / 2, BUMP);
    let next: u32 = env.storage().instance().get(&DataKey::NextIndex).unwrap_or(0);
    for index in 0..next {
        let key = DataKey::Leaf(index);
        if env.storage().persistent().has(&key) {
            env.storage().persistent().extend_ttl(&key, BUMP / 2, BUMP);
        }
    }
}

fn recipients(env: &Env) -> Vec<Address> {
    env.storage().instance().get(&DataKey::Recipients).unwrap()
}

fn allowed(env: &Env, to: &Address) -> bool {
    for recipient in recipients(env).iter() {
        if recipient == *to {
            return true;
        }
    }
    false
}

fn known_root(env: &Env, root: &BytesN<32>) -> bool {
    let current: BytesN<32> = env.storage().instance().get(&DataKey::CurrentRoot).unwrap();
    if current == *root {
        return true;
    }
    for i in 0..ROOT_HISTORY {
        if let Some(stored) = env.storage().instance().get::<_, BytesN<32>>(&DataKey::Root(i)) {
            if stored == *root {
                return true;
            }
        }
    }
    false
}

fn remember_root(env: &Env, root: &BytesN<32>) {
    let cursor: u32 = env.storage().instance().get(&DataKey::RootCursor).unwrap_or(0);
    env.storage().instance().set(&DataKey::Root(cursor), root);
    env.storage()
        .instance()
        .set(&DataKey::RootCursor, &((cursor + 1) % ROOT_HISTORY));
    env.storage().instance().set(&DataKey::CurrentRoot, root);
}

fn insert_leaf(env: &Env, leaf: &BytesN<32>) -> Result<BytesN<32>, Error> {
    let mut index: u32 = env.storage().instance().get(&DataKey::NextIndex).unwrap();
    if index >= (1 << LEVELS) {
        return Err(Error::TreeFull);
    }
    env.storage().persistent().set(&DataKey::Leaf(index), leaf);
    env.storage()
        .persistent()
        .extend_ttl(&DataKey::Leaf(index), BUMP / 2, BUMP);
    let mut current = leaf.clone();
    for level in 0..LEVELS {
        if index % 2 == 0 {
            env.storage().instance().set(&DataKey::Filled(level), &current);
            let zero: BytesN<32> = env.storage().instance().get(&DataKey::Zero(level)).unwrap();
            current = hash2(env, &current, &zero);
        } else {
            let left: BytesN<32> = env.storage().instance().get(&DataKey::Filled(level)).unwrap();
            current = hash2(env, &left, &current);
        }
        index /= 2;
    }
    let next: u32 = env.storage().instance().get(&DataKey::NextIndex).unwrap();
    env.storage()
        .instance()
        .set(&DataKey::NextIndex, &(next + 1));
    remember_root(env, &current);
    Ok(current)
}

#[contractimpl]
impl Pool {
    pub fn __constructor(
        env: Env,
        token: Address,
        denomination: i128,
        recipients: Vec<Address>,
    ) -> Result<(), Error> {
        if denomination <= 0 {
            return Err(Error::BadAmount);
        }
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage()
            .instance()
            .set(&DataKey::Denomination, &denomination);
        env.storage()
            .instance()
            .set(&DataKey::Recipients, &recipients);
        env.storage().instance().set(&DataKey::NextIndex, &0u32);
        env.storage().instance().set(&DataKey::RootCursor, &0u32);
        env.storage().instance().set(&DataKey::DepositCount, &0u32);
        env.storage().instance().set(&DataKey::WithdrawCount, &0u32);

        let mut zero = BytesN::from_array(&env, &[0u8; 32]);
        env.storage().instance().set(&DataKey::Zero(0), &zero);
        for level in 0..LEVELS {
            env.storage().instance().set(&DataKey::Zero(level), &zero);
            env.storage().instance().set(&DataKey::Filled(level), &zero);
            zero = hash2(&env, &zero, &zero);
        }
        remember_root(&env, &zero);
        Ok(())
    }

    pub fn deposit(env: Env, from: Address, commitment: BytesN<32>) -> Result<BytesN<32>, Error> {
        bump(&env);
        from.require_auth();
        if canonical_fr(&env, &commitment).is_none() {
            return Err(Error::BadPublicInput);
        }
        let token: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        let denomination: i128 = env.storage().instance().get(&DataKey::Denomination).unwrap();
        token::Client::new(&env, &token).transfer(&from, &env.current_contract_address(), &denomination);
        let root = insert_leaf(&env, &commitment)?;
        let count: u32 = env.storage().instance().get(&DataKey::DepositCount).unwrap();
        env.storage()
            .instance()
            .set(&DataKey::DepositCount, &(count + 1));
        Ok(root)
    }

    pub fn withdraw(
        env: Env,
        proof: Proof,
        root: BytesN<32>,
        nullifier: BytesN<32>,
        recipient: Address,
    ) -> Result<(), Error> {
        bump(&env);
        if !allowed(&env, &recipient) {
            return Err(Error::RecipientNotAllowed);
        }
        if !known_root(&env, &root) {
            return Err(Error::UnknownRoot);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::Nullifier(nullifier.clone()))
        {
            return Err(Error::Spent);
        }
        let denomination: i128 = env.storage().instance().get(&DataKey::Denomination).unwrap();
        let recipient_field = field_from_label(&env, &recipient.to_string().to_bytes());
        let mut amount_bytes = [0u8; 32];
        let amount = denomination as u128;
        amount_bytes[16..].copy_from_slice(&amount.to_be_bytes());
        let amount_field = BytesN::from_array(&env, &amount_bytes);
        let payout = hash2(&env, &recipient_field, &amount_field);

        let mut pubs = Vec::new(&env);
        for bytes in [
            payout,
            root.clone(),
            nullifier.clone(),
            recipient_field,
            amount_field,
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
        let token: Address = env.storage().instance().get(&DataKey::Token).unwrap();
        token::Client::new(&env, &token).transfer(
            &env.current_contract_address(),
            &recipient,
            &denomination,
        );
        let count: u32 = env.storage().instance().get(&DataKey::WithdrawCount).unwrap();
        env.storage()
            .instance()
            .set(&DataKey::WithdrawCount, &(count + 1));
        Ok(())
    }

    pub fn current_root(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::CurrentRoot).unwrap()
    }

    pub fn next_index(env: Env) -> u32 {
        env.storage().instance().get(&DataKey::NextIndex).unwrap()
    }

    pub fn leaf(env: Env, index: u32) -> BytesN<32> {
        bump(&env);
        let key = DataKey::Leaf(index);
        env.storage().persistent().extend_ttl(&key, BUMP / 2, BUMP);
        env.storage().persistent().get(&key).unwrap()
    }

    pub fn denomination(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::Denomination).unwrap()
    }

    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Token).unwrap()
    }

    pub fn poseidon2(env: Env, left: BytesN<32>, right: BytesN<32>) -> BytesN<32> {
        hash2(&env, &left, &right)
    }
}
