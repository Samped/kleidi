#![no_std]

mod encoding;
mod test;

use encoding::{
    deposit_intent_hash, intent_hash, key_hash, owner_message, payment_message, PUBLIC_KEY_LEN,
    SIGNATURE_LEN,
};
use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    symbol_short,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, Symbol, TryFromVal, Vec,
};

const TRANSFER_FN: Symbol = symbol_short!("transfer");
const DEPOSIT_FN: Symbol = symbol_short!("deposit");
const BUCKETS: u32 = 25;
const BUCKET_LEN: usize = 20;
const BUCKET_BYTES: usize = BUCKETS as usize * BUCKET_LEN;
const TTL_THRESHOLD: u32 = 17_280;
const TTL_EXTEND: u32 = 120_960;
const MAX_LANES: u32 = 8;

#[contract]
pub struct Vault;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    Frozen = 1,
    BadKey = 2,
    BadContext = 3,
    RecipientNotAllowed = 4,
    LimitExceeded = 5,
    DailyLimitExceeded = 6,
    BadIntent = 7,
    BadNextKey = 8,
    BadLane = 9,
    BadSignature = 10,
    NotFound = 11,
    DelayPending = 12,
    NoRecovery = 13,
    BadNonce = 14,
    BadGuardians = 15,
    LaneBudgetExceeded = 16,
    AlreadyInitialized = 17,
    RecoveryPending = 18,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signature {
    pub intent_hash: BytesN<32>,
    pub lane_id: u32,
    pub next_key_hash: BytesN<32>,
    pub public_key: Bytes,
    pub sig: Bytes,
    pub signature_payload: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GuardianSig {
    pub public_key: Bytes,
    pub sig: Bytes,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub recipients: Vec<Address>,
    pub max_payment: i128,
    pub daily_limit: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LaneState {
    pub key_hash: BytesN<32>,
    pub step: u64,
    pub budget: i128,
    pub spent: i128,
    pub spent_day: u64,
    /// The key of the last payment, until it has a record of its own. Always 32 bytes, so a
    /// payment pays no new rent for it. See `record_used_key`.
    pub used_key: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Recovery {
    pub new_key_hashes: Vec<BytesN<32>>,
    pub ready_time: u64,
    pub nonce: u64,
    pub frozen_before: bool,
    pub frozen_during: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultStatus {
    pub frozen: bool,
    pub token: Address,
    pub max_payment: i128,
    pub daily_limit: i128,
    pub owner_nonce: u64,
    pub recovery_nonce: u64,
    pub lane0_step: u64,
    pub lane0_key_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Token,
    Recipients,
    MaxPayment,
    DailyLimit,
    Buckets,
    Frozen,
    Owner,
    OwnerNonce,
    Guardians,
    Recovery,
    RecoveryNonce,
    RecoveryDelay,
    Lane(u32),
    LaneCount,
    Pool,
    PoolDenomination,
}

fn bump(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

/// No key: a lane's `used_key` when there is nothing left to record.
fn no_key(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0; 32])
}

/// Record a used key for good, by its hash. The network may archive the record, but it can never
/// be read as missing: a transaction must restore it first. The value packs the lane (top byte)
/// with the step.
fn record_key(env: &Env, lane_id: u32, step: u64, hash: &BytesN<32>) {
    let value = ((lane_id as u64) << 56) | step;
    let store = env.storage().persistent();
    store.set(hash, &value);
    store.extend_ttl(hash, TTL_THRESHOLD, TTL_EXTEND);
}

/// Move the key of the lane's last payment from the lane to its own record.
fn record_last_key(env: &Env, lane_id: u32, lane: &mut LaneState) -> bool {
    let none = no_key(env);
    if lane.used_key == none {
        return false;
    }
    record_key(env, lane_id, lane.step - 1, &lane.used_key);
    lane.used_key = none;
    true
}

/// The lane and step an old key was used at, if it was ever used.
fn old_key(env: &Env, hash: &BytesN<32>) -> Option<(u32, u64)> {
    for lane_id in existing_lane_ids(env).iter() {
        if let Ok(lane) = get_lane(env, lane_id) {
            if lane.used_key == *hash {
                return Some((lane_id, lane.step.saturating_sub(1)));
            }
        }
    }
    let value: u64 = env.storage().persistent().get(hash)?;
    Some(((value >> 56) as u32, value & 0x00ff_ffff_ffff_ffff))
}

/// The step an old key was used at, if this lane ever used it.
fn old_key_step(env: &Env, lane_id: u32, hash: &BytesN<32>) -> Option<u64> {
    old_key(env, hash).and_then(|(lane, step)| (lane == lane_id).then_some(step))
}

fn existing_lane_ids(env: &Env) -> Vec<u32> {
    let mut ids = Vec::new(env);
    for lane_id in 0..MAX_LANES {
        if env.storage().instance().has(&DataKey::Lane(lane_id)) {
            ids.push_back(lane_id);
        }
    }
    ids
}

fn hashes_extra(env: &Env, hashes: &Vec<BytesN<32>>) -> Bytes {
    let xdr = hashes.clone().to_xdr(env);
    env.crypto().sha256(&xdr).into()
}

fn install_recovery_keys(env: &Env, hashes: &Vec<BytesN<32>>) -> Result<(), Error> {
    let lane_ids = existing_lane_ids(env);
    if hashes.len() != lane_ids.len() {
        return Err(Error::BadLane);
    }
    for (idx, lane_id) in lane_ids.iter().enumerate() {
        let new_hash = hashes.get(idx as u32).ok_or(Error::BadLane)?;
        let mut lane = get_lane(env, lane_id)?;
        if known_key(env, &new_hash) {
            return Err(Error::BadNextKey);
        }
        record_last_key(env, lane_id, &mut lane);
        record_key(env, lane_id, lane.step, &lane.key_hash);
        lane.key_hash = new_hash;
        lane.step += 1;
        put_lane(env, lane_id, &lane);
    }
    Ok(())
}

fn get_lane(env: &Env, lane_id: u32) -> Result<LaneState, Error> {
    env.storage()
        .instance()
        .get(&DataKey::Lane(lane_id))
        .ok_or(Error::BadLane)
}

fn put_lane(env: &Env, lane_id: u32, lane: &LaneState) {
    env.storage().instance().set(&DataKey::Lane(lane_id), lane);
}

fn remember_freeze(env: &Env) {
    env.storage().instance().set(&DataKey::Frozen, &true);
    if let Some(mut recovery) = env.storage().instance().get::<_, Recovery>(&DataKey::Recovery) {
        recovery.frozen_before = true;
        recovery.frozen_during = true;
        env.storage().instance().set(&DataKey::Recovery, &recovery);
    }
}

fn finish_cancel(env: &Env, nonce: u64) {
    let recovery: Recovery = env
        .storage()
        .instance()
        .get(&DataKey::Recovery)
        .unwrap();
    env.storage().instance().remove(&DataKey::Recovery);
    env.storage()
        .instance()
        .set(&DataKey::RecoveryNonce, &(nonce + 1));
    env.storage()
        .instance()
        .set(&DataKey::Frozen, &recovery.frozen_before);
}

fn current_hour(env: &Env) -> u64 {
    env.ledger().timestamp() / 3600
}

/// Hourly spending, packed as 20 bytes per bucket: the hour (u32) and the amount (i128).
/// Every payment rewrites this, and the network charges by the byte.
fn load_buckets(env: &Env) -> [u8; BUCKET_BYTES] {
    env.storage()
        .instance()
        .get::<_, BytesN<BUCKET_BYTES>>(&DataKey::Buckets)
        .map(|packed| packed.to_array())
        .unwrap_or([0; BUCKET_BYTES])
}

fn read_bucket(packed: &[u8; BUCKET_BYTES], idx: usize) -> (u64, i128) {
    let at = idx * BUCKET_LEN;
    let mut hour = [0u8; 4];
    let mut amount = [0u8; 16];
    hour.copy_from_slice(&packed[at..at + 4]);
    amount.copy_from_slice(&packed[at + 4..at + BUCKET_LEN]);
    (u32::from_be_bytes(hour) as u64, i128::from_be_bytes(amount))
}

fn rolling_spend(env: &Env) -> i128 {
    let now = current_hour(env);
    let packed = load_buckets(env);
    let mut sum = 0i128;
    for idx in 0..BUCKETS as usize {
        let (hour, amount) = read_bucket(&packed, idx);
        if hour + 24 >= now && hour <= now {
            sum += amount;
        }
    }
    sum
}

fn add_spend(env: &Env, amount: i128) {
    let now = current_hour(env);
    let idx = (now % BUCKETS as u64) as usize;
    let mut packed = load_buckets(env);
    let (hour, spent) = read_bucket(&packed, idx);
    let total = if hour == now { spent + amount } else { amount };
    let at = idx * BUCKET_LEN;
    packed[at..at + 4].copy_from_slice(&(now as u32).to_be_bytes());
    packed[at + 4..at + BUCKET_LEN].copy_from_slice(&total.to_be_bytes());
    env.storage()
        .instance()
        .set(&DataKey::Buckets, &BytesN::from_array(env, &packed));
}

fn recipient_allowed(env: &Env, to: &Address) -> bool {
    let recipients: Vec<Address> = env
        .storage()
        .instance()
        .get(&DataKey::Recipients)
        .unwrap();
    for recipient in recipients.iter() {
        if recipient == *to {
            return true;
        }
    }
    false
}

fn require_pk(public_key: &Bytes) -> Result<(), Error> {
    if public_key.len() != PUBLIC_KEY_LEN {
        return Err(Error::BadKey);
    }
    Ok(())
}

fn require_sig_bytes(sig: &Bytes) -> Result<(), Error> {
    if sig.len() != SIGNATURE_LEN {
        return Err(Error::BadSignature);
    }
    Ok(())
}

fn verify_mldsa(env: &Env, public_key: &Bytes, message: &BytesN<32>, sig: &Bytes) {
    let context = Bytes::new(env);
    let pk = BytesN::<1952>::try_from_val(env, public_key.as_val()).unwrap();
    let signature = BytesN::<3309>::try_from_val(env, sig.as_val()).unwrap();
    env.crypto()
        .ml_dsa_65_verify(&pk, &Bytes::from(message.clone()), &signature, &context);
}

fn guardian_hashes(env: &Env) -> Vec<BytesN<32>> {
    env.storage().instance().get(&DataKey::Guardians).unwrap()
}

fn verify_guardian_set(
    env: &Env,
    message: &BytesN<32>,
    sigs: &Vec<GuardianSig>,
) -> Result<(), Error> {
    if sigs.len() < 2 {
        return Err(Error::BadGuardians);
    }
    let allowed = guardian_hashes(env);
    let mut seen: Vec<BytesN<32>> = Vec::new(env);
    for sig in sigs.iter() {
        require_pk(&sig.public_key)?;
        require_sig_bytes(&sig.sig)?;
        let hash = key_hash(env, &sig.public_key);
        let mut known = false;
        for allowed_hash in allowed.iter() {
            if allowed_hash == hash {
                known = true;
            }
        }
        if !known {
            return Err(Error::BadGuardians);
        }
        for prev in seen.iter() {
            if prev == hash {
                return Err(Error::BadGuardians);
            }
        }
        seen.push_back(hash);
        verify_mldsa(env, &sig.public_key, message, &sig.sig);
    }
    Ok(())
}

/// Whether any lane uses this key now or ever did. Every way to install a key asks this first, so
/// a used key can never work again, on any lane.
fn known_key(env: &Env, hash: &BytesN<32>) -> bool {
    let current = existing_lane_ids(env)
        .iter()
        .any(|lane_id| get_lane(env, lane_id).is_ok_and(|lane| lane.key_hash == *hash));
    current || old_key(env, hash).is_some()
}

fn contract_context(context: &Context) -> Result<soroban_sdk::auth::ContractContext, Error> {
    match context {
        Context::Contract(c) => Ok(c.clone()),
        _ => Err(Error::BadContext),
    }
}

fn parse_transfer_args(
    env: &Env,
    context: &soroban_sdk::auth::ContractContext,
) -> Result<(Address, i128), Error> {
    let token: Address = env.storage().instance().get(&DataKey::Token).unwrap();
    if context.contract != token || context.fn_name != TRANSFER_FN || context.args.len() != 3 {
        return Err(Error::BadContext);
    }
    let from = Address::try_from_val(env, &context.args.get(0).unwrap()).unwrap();
    let to = Address::try_from_val(env, &context.args.get(1).unwrap()).unwrap();
    let amount = i128::try_from_val(env, &context.args.get(2).unwrap()).unwrap();
    if from != env.current_contract_address() {
        return Err(Error::BadContext);
    }
    Ok((to, amount))
}

fn parse_spend(
    env: &Env,
    contexts: &Vec<Context>,
) -> Result<(Address, Address, i128, BytesN<32>), Error> {
    let token: Address = env.storage().instance().get(&DataKey::Token).unwrap();
    let vault = env.current_contract_address();
    if contexts.len() == 1 {
        let context = contract_context(&contexts.get(0).unwrap())?;
        let (to, amount) = parse_transfer_args(env, &context)?;
        if let Some(pool) = env.storage().instance().get::<_, Address>(&DataKey::Pool) {
            if to == pool {
                return Err(Error::BadContext);
            }
        }
        let intent = intent_hash(env, &token, &vault, &to, amount);
        return Ok((token, to, amount, intent));
    }
    if contexts.len() != 2 {
        return Err(Error::BadContext);
    }
    let pool: Address = env
        .storage()
        .instance()
        .get(&DataKey::Pool)
        .ok_or(Error::BadContext)?;
    let denomination: i128 = env
        .storage()
        .instance()
        .get(&DataKey::PoolDenomination)
        .ok_or(Error::BadContext)?;
    let first = contract_context(&contexts.get(0).unwrap())?;
    let second = contract_context(&contexts.get(1).unwrap())?;
    let (deposit, transfer) = if first.fn_name == DEPOSIT_FN {
        (first, second)
    } else {
        (second, first)
    };
    if deposit.contract != pool || deposit.fn_name != DEPOSIT_FN || deposit.args.len() != 2 {
        return Err(Error::BadContext);
    }
    let from = Address::try_from_val(env, &deposit.args.get(0).unwrap()).unwrap();
    let commitment = match BytesN::<32>::try_from_val(env, &deposit.args.get(1).unwrap()) {
        Ok(value) => value,
        Err(_) => return Err(Error::BadContext),
    };
    if from != vault {
        return Err(Error::BadContext);
    }
    let (to, amount) = parse_transfer_args(env, &transfer)?;
    if to != pool || amount != denomination {
        return Err(Error::BadContext);
    }
    let intent = deposit_intent_hash(env, &pool, &vault, &commitment);
    Ok((token, to, amount, intent))
}

#[contractimpl]
impl Vault {
    pub fn __constructor(
        env: Env,
        token: Address,
        lane0_key_hash: BytesN<32>,
        owner_key_hash: BytesN<32>,
        guardians: Vec<BytesN<32>>,
        recipients: Vec<Address>,
        max_payment: i128,
        daily_limit: i128,
        recovery_delay: u64,
    ) -> Result<(), Error> {
        if guardians.len() != 3 {
            return Err(Error::BadGuardians);
        }
        if max_payment <= 0 || daily_limit <= 0 {
            return Err(Error::LimitExceeded);
        }
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage()
            .instance()
            .set(&DataKey::Recipients, &recipients);
        env.storage()
            .instance()
            .set(&DataKey::MaxPayment, &max_payment);
        env.storage()
            .instance()
            .set(&DataKey::DailyLimit, &daily_limit);
        env.storage().instance().set(&DataKey::Frozen, &false);
        env.storage()
            .instance()
            .set(&DataKey::Owner, &owner_key_hash);
        env.storage().instance().set(&DataKey::OwnerNonce, &0u64);
        env.storage()
            .instance()
            .set(&DataKey::Guardians, &guardians);
        env.storage()
            .instance()
            .set(&DataKey::RecoveryNonce, &0u64);
        env.storage()
            .instance()
            .set(&DataKey::RecoveryDelay, &recovery_delay);
        env.storage().instance().set(&DataKey::LaneCount, &1u32);
        put_lane(
            &env,
            0,
            &LaneState {
                key_hash: lane0_key_hash,
                step: 0,
                budget: daily_limit,
                spent: 0,
                spent_day: env.ledger().timestamp() / 86_400,
                used_key: no_key(&env),
            },
        );
        env.storage()
            .instance()
            .set(&DataKey::Buckets, &load_buckets(&env));
        bump(&env);
        Ok(())
    }

    pub fn add_lane(
        env: Env,
        lane_id: u32,
        key_hash: BytesN<32>,
        budget: i128,
        owner_public_key: Bytes,
        owner_sig: Bytes,
    ) -> Result<(), Error> {
        bump(&env);
        if lane_id == 0 || lane_id >= MAX_LANES {
            return Err(Error::BadLane);
        }
        if env.storage().instance().has(&DataKey::Lane(lane_id)) {
            return Err(Error::BadLane);
        }
        require_pk(&owner_public_key)?;
        require_sig_bytes(&owner_sig)?;
        let owner: BytesN<32> = env.storage().instance().get(&DataKey::Owner).unwrap();
        if key_hash_of(&env, &owner_public_key) != owner {
            return Err(Error::BadKey);
        }
        let nonce: u64 = env.storage().instance().get(&DataKey::OwnerNonce).unwrap();
        let mut extra = Bytes::new(&env);
        extra.extend_from_array(&lane_id.to_be_bytes());
        extra.append(&Bytes::from(key_hash.clone()));
        extra.extend_from_array(&budget.to_be_bytes());
        let message = owner_message(&env, &env.current_contract_address(), b"kleidi-lane", nonce, Some(&extra));
        verify_mldsa(&env, &owner_public_key, &message, &owner_sig);
        if known_key(&env, &key_hash) {
            return Err(Error::BadNextKey);
        }
        put_lane(
            &env,
            lane_id,
            &LaneState {
                key_hash,
                step: 0,
                budget,
                spent: 0,
                spent_day: env.ledger().timestamp() / 86_400,
                used_key: no_key(&env),
            },
        );
        let count: u32 = env.storage().instance().get(&DataKey::LaneCount).unwrap();
        env.storage()
            .instance()
            .set(&DataKey::LaneCount, &(count + 1));
        env.storage()
            .instance()
            .set(&DataKey::OwnerNonce, &(nonce + 1));
        Ok(())
    }

    pub fn set_policy(
        env: Env,
        policy: Policy,
        owner_public_key: Bytes,
        owner_sig: Bytes,
    ) -> Result<(), Error> {
        bump(&env);
        require_pk(&owner_public_key)?;
        require_sig_bytes(&owner_sig)?;
        let owner: BytesN<32> = env.storage().instance().get(&DataKey::Owner).unwrap();
        if key_hash(&env, &owner_public_key) != owner {
            return Err(Error::BadKey);
        }
        if policy.max_payment <= 0 || policy.daily_limit <= 0 {
            return Err(Error::LimitExceeded);
        }
        let nonce: u64 = env.storage().instance().get(&DataKey::OwnerNonce).unwrap();
        let policy_xdr = policy.clone().to_xdr(&env);
        let extra = env.crypto().sha256(&policy_xdr);
        let message = owner_message(&env, &env.current_contract_address(), b"kleidi-policy", nonce, Some(&extra.into()));
        verify_mldsa(&env, &owner_public_key, &message, &owner_sig);
        env.storage()
            .instance()
            .set(&DataKey::Recipients, &policy.recipients);
        env.storage()
            .instance()
            .set(&DataKey::MaxPayment, &policy.max_payment);
        env.storage()
            .instance()
            .set(&DataKey::DailyLimit, &policy.daily_limit);
        env.storage()
            .instance()
            .set(&DataKey::OwnerNonce, &(nonce + 1));
        Ok(())
    }

    pub fn freeze(
        env: Env,
        public_key: Bytes,
        sig: Bytes,
        as_guardian: bool,
    ) -> Result<(), Error> {
        bump(&env);
        require_pk(&public_key)?;
        require_sig_bytes(&sig)?;
        if as_guardian {
            return Err(Error::BadGuardians);
        }
        let owner: BytesN<32> = env.storage().instance().get(&DataKey::Owner).unwrap();
        if key_hash(&env, &public_key) != owner {
            return Err(Error::BadKey);
        }
        let nonce: u64 = env.storage().instance().get(&DataKey::OwnerNonce).unwrap();
        let message = owner_message(&env, &env.current_contract_address(), b"kleidi-freeze", nonce, None);
        verify_mldsa(&env, &public_key, &message, &sig);
        remember_freeze(&env);
        env.storage()
            .instance()
            .set(&DataKey::OwnerNonce, &(nonce + 1));
        Ok(())
    }

    pub fn freeze_guardians(env: Env, sigs: Vec<GuardianSig>) -> Result<(), Error> {
        bump(&env);
        let nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::RecoveryNonce)
            .unwrap();
        let message = owner_message(&env, &env.current_contract_address(), b"kleidi-gfreeze", nonce, None);
        verify_guardian_set(&env, &message, &sigs)?;
        remember_freeze(&env);
        env.storage()
            .instance()
            .set(&DataKey::RecoveryNonce, &(nonce + 1));
        Ok(())
    }

    pub fn report(
        env: Env,
        lane_id: u32,
        step: u64,
        a: Signature,
        b: Signature,
    ) -> Result<bool, Error> {
        bump(&env);
        if a.lane_id != lane_id || b.lane_id != lane_id {
            return Err(Error::BadLane);
        }
        require_pk(&a.public_key)?;
        require_pk(&b.public_key)?;
        require_sig_bytes(&a.sig)?;
        require_sig_bytes(&b.sig)?;
        let lane = get_lane(&env, lane_id)?;
        if step > lane.step {
            return Err(Error::NotFound);
        }
        let signer = key_hash(&env, &a.public_key);
        if key_hash(&env, &b.public_key) != signer {
            return Err(Error::BadKey);
        }
        let matches = if step == lane.step {
            signer == lane.key_hash
        } else {
            old_key_step(&env, lane_id, &signer) == Some(step)
        };
        if !matches {
            return Err(Error::BadKey);
        }
        let vault = env.current_contract_address();
        let msg_a = payment_message(
            &env,
            &vault,
            lane_id,
            step,
            &a.signature_payload,
            &a.next_key_hash,
            &a.intent_hash,
        );
        let msg_b = payment_message(
            &env,
            &vault,
            lane_id,
            step,
            &b.signature_payload,
            &b.next_key_hash,
            &b.intent_hash,
        );
        verify_mldsa(&env, &a.public_key, &msg_a, &a.sig);
        verify_mldsa(&env, &b.public_key, &msg_b, &b.sig);

        let conflict = a.intent_hash != b.intent_hash || a.next_key_hash != b.next_key_hash;
        if !conflict {
            return Ok(false);
        }
        if step == lane.step {
            remember_freeze(&env);
            return Ok(true);
        }
        Ok(false)
    }

    pub fn propose(
        env: Env,
        new_key_hash: BytesN<32>,
        sigs: Vec<GuardianSig>,
    ) -> Result<(), Error> {
        if existing_lane_ids(&env).len() != 1 {
            return Err(Error::BadLane);
        }
        let mut hashes = Vec::new(&env);
        hashes.push_back(new_key_hash);
        Self::propose_lanes(env, hashes, sigs)
    }

    pub fn propose_lanes(
        env: Env,
        new_key_hashes: Vec<BytesN<32>>,
        sigs: Vec<GuardianSig>,
    ) -> Result<(), Error> {
        bump(&env);
        if env.storage().instance().has(&DataKey::Recovery) {
            return Err(Error::RecoveryPending);
        }
        if new_key_hashes.len() != existing_lane_ids(&env).len() {
            return Err(Error::BadLane);
        }
        let nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::RecoveryNonce)
            .unwrap();
        let extra = hashes_extra(&env, &new_key_hashes);
        let message = owner_message(
            &env,
            &env.current_contract_address(),
            b"kleidi-recover",
            nonce,
            Some(&extra),
        );
        verify_guardian_set(&env, &message, &sigs)?;
        let delay: u64 = env
            .storage()
            .instance()
            .get(&DataKey::RecoveryDelay)
            .unwrap();
        let frozen_before: bool = env
            .storage()
            .instance()
            .get(&DataKey::Frozen)
            .unwrap_or(false);
        let recovery = Recovery {
            new_key_hashes,
            ready_time: env.ledger().timestamp() + delay,
            nonce,
            frozen_before,
            frozen_during: false,
        };
        env.storage()
            .instance()
            .set(&DataKey::Recovery, &recovery);
        env.storage().instance().set(&DataKey::Frozen, &true);
        Ok(())
    }

    pub fn execute(env: Env) -> Result<(), Error> {
        bump(&env);
        let recovery: Recovery = env
            .storage()
            .instance()
            .get(&DataKey::Recovery)
            .ok_or(Error::NoRecovery)?;
        if env.ledger().timestamp() < recovery.ready_time {
            return Err(Error::DelayPending);
        }
        install_recovery_keys(&env, &recovery.new_key_hashes)?;
        let nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::RecoveryNonce)
            .unwrap();
        env.storage()
            .instance()
            .set(&DataKey::RecoveryNonce, &(nonce + 1));
        env.storage().instance().remove(&DataKey::Recovery);
        env.storage()
            .instance()
            .set(&DataKey::Frozen, &recovery.frozen_during);
        Ok(())
    }

    pub fn unfreeze(
        env: Env,
        public_key: Bytes,
        sig: Bytes,
    ) -> Result<(), Error> {
        bump(&env);
        require_pk(&public_key)?;
        require_sig_bytes(&sig)?;
        let owner: BytesN<32> = env.storage().instance().get(&DataKey::Owner).unwrap();
        if key_hash(&env, &public_key) != owner {
            return Err(Error::BadKey);
        }
        let nonce: u64 = env.storage().instance().get(&DataKey::OwnerNonce).unwrap();
        let message = owner_message(
            &env,
            &env.current_contract_address(),
            b"kleidi-unfreeze",
            nonce,
            None,
        );
        verify_mldsa(&env, &public_key, &message, &sig);
        env.storage().instance().set(&DataKey::Frozen, &false);
        env.storage()
            .instance()
            .set(&DataKey::OwnerNonce, &(nonce + 1));
        Ok(())
    }

    pub fn cancel_recovery(
        env: Env,
        owner_public_key: Bytes,
        owner_sig: Bytes,
    ) -> Result<(), Error> {
        bump(&env);
        if !env.storage().instance().has(&DataKey::Recovery) {
            return Err(Error::NoRecovery);
        }
        require_pk(&owner_public_key)?;
        require_sig_bytes(&owner_sig)?;
        let owner: BytesN<32> = env.storage().instance().get(&DataKey::Owner).unwrap();
        if key_hash(&env, &owner_public_key) != owner {
            return Err(Error::BadKey);
        }
        let nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::RecoveryNonce)
            .unwrap();
        let message = owner_message(&env, &env.current_contract_address(), b"kleidi-cancel", nonce, None);
        verify_mldsa(&env, &owner_public_key, &message, &owner_sig);
        finish_cancel(&env, nonce);
        Ok(())
    }

    pub fn cancel_recovery_guardians(env: Env, sigs: Vec<GuardianSig>) -> Result<(), Error> {
        bump(&env);
        if !env.storage().instance().has(&DataKey::Recovery) {
            return Err(Error::NoRecovery);
        }
        let nonce: u64 = env
            .storage()
            .instance()
            .get(&DataKey::RecoveryNonce)
            .unwrap();
        let message = owner_message(&env, &env.current_contract_address(), b"kleidi-cancel", nonce, None);
        verify_guardian_set(&env, &message, &sigs)?;
        finish_cancel(&env, nonce);
        Ok(())
    }

    pub fn status(env: Env) -> VaultStatus {
        bump(&env);
        let lane = get_lane(&env, 0).unwrap();
        VaultStatus {
            frozen: env.storage().instance().get(&DataKey::Frozen).unwrap(),
            token: env.storage().instance().get(&DataKey::Token).unwrap(),
            max_payment: env.storage().instance().get(&DataKey::MaxPayment).unwrap(),
            daily_limit: env.storage().instance().get(&DataKey::DailyLimit).unwrap(),
            owner_nonce: env.storage().instance().get(&DataKey::OwnerNonce).unwrap(),
            recovery_nonce: env
                .storage()
                .instance()
                .get(&DataKey::RecoveryNonce)
                .unwrap(),
            lane0_step: lane.step,
            lane0_key_hash: lane.key_hash,
        }
    }

    /// Give the key of a lane's last payment its permanent record now. The next payment does this
    /// itself if nobody has, but the record's rent would push it above the fee that x402
    /// facilitators accept. Anyone may call this, because it only makes a used key's record final.
    pub fn record_used_key(env: Env, lane_id: u32) -> Result<bool, Error> {
        let mut lane = get_lane(&env, lane_id)?;
        let recorded = record_last_key(&env, lane_id, &mut lane);
        if recorded {
            put_lane(&env, lane_id, &lane);
        }
        Ok(recorded)
    }

    pub fn lane(env: Env, lane_id: u32) -> Result<LaneState, Error> {
        get_lane(&env, lane_id)
    }

    pub fn rolling_spend_view(env: Env) -> i128 {
        rolling_spend(&env)
    }

    pub fn set_pool(
        env: Env,
        pool: Address,
        denomination: i128,
        owner_public_key: Bytes,
        owner_sig: Bytes,
    ) -> Result<(), Error> {
        bump(&env);
        require_pk(&owner_public_key)?;
        require_sig_bytes(&owner_sig)?;
        if denomination <= 0 {
            return Err(Error::LimitExceeded);
        }
        let owner: BytesN<32> = env.storage().instance().get(&DataKey::Owner).unwrap();
        if key_hash(&env, &owner_public_key) != owner {
            return Err(Error::BadKey);
        }
        let nonce: u64 = env.storage().instance().get(&DataKey::OwnerNonce).unwrap();
        let mut extra = Bytes::new(&env);
        extra.append(&pool.clone().to_string().to_bytes());
        extra.extend_from_array(&denomination.to_be_bytes());
        let message = owner_message(
            &env,
            &env.current_contract_address(),
            b"kleidi-pool",
            nonce,
            Some(&extra),
        );
        verify_mldsa(&env, &owner_public_key, &message, &owner_sig);
        env.storage().instance().set(&DataKey::Pool, &pool);
        env.storage()
            .instance()
            .set(&DataKey::PoolDenomination, &denomination);
        env.storage()
            .instance()
            .set(&DataKey::OwnerNonce, &(nonce + 1));
        Ok(())
    }

    pub fn pool(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Pool)
    }
}

fn key_hash_of(env: &Env, public_key: &Bytes) -> BytesN<32> {
    key_hash(env, public_key)
}

#[contractimpl]
impl CustomAccountInterface for Vault {
    type Signature = Signature;
    type Error = Error;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        bump(&env);
        let frozen: bool = env.storage().instance().get(&DataKey::Frozen).unwrap();
        if frozen {
            return Err(Error::Frozen);
        }
        require_pk(&signature.public_key)?;
        require_sig_bytes(&signature.sig)?;
        let mut lane = get_lane(&env, signature.lane_id)?;
        if key_hash(&env, &signature.public_key) != lane.key_hash {
            return Err(Error::BadKey);
        }
        let day = env.ledger().timestamp() / 86_400;
        if lane.spent_day != day {
            lane.spent = 0;
            lane.spent_day = day;
        }

        let (_token, to, amount, computed) = parse_spend(&env, &auth_contexts)?;
        if !recipient_allowed(&env, &to) {
            return Err(Error::RecipientNotAllowed);
        }
        let max_payment: i128 = env.storage().instance().get(&DataKey::MaxPayment).unwrap();
        if amount <= 0 || amount > max_payment {
            return Err(Error::LimitExceeded);
        }
        let daily_limit: i128 = env.storage().instance().get(&DataKey::DailyLimit).unwrap();
        if rolling_spend(&env) + amount > daily_limit {
            return Err(Error::DailyLimitExceeded);
        }
        if lane.spent + amount > lane.budget {
            return Err(Error::LaneBudgetExceeded);
        }

        if computed != signature.intent_hash {
            return Err(Error::BadIntent);
        }

        let payload: BytesN<32> = signature_payload.into();
        if payload != signature.signature_payload {
            return Err(Error::BadSignature);
        }
        let message = payment_message(
            &env,
            &env.current_contract_address(),
            signature.lane_id,
            lane.step,
            &payload,
            &signature.next_key_hash,
            &signature.intent_hash,
        );
        verify_mldsa(&env, &signature.public_key, &message, &signature.sig);

        if known_key(&env, &signature.next_key_hash) {
            return Err(Error::BadNextKey);
        }

        record_last_key(&env, signature.lane_id, &mut lane);
        lane.used_key = lane.key_hash.clone();
        lane.key_hash = signature.next_key_hash;
        lane.step += 1;
        lane.spent += amount;
        put_lane(&env, signature.lane_id, &lane);
        add_spend(&env, amount);
        Ok(())
    }
}

// Silence unused import if Hash conversion needs it.
#[allow(dead_code)]
fn _keep_hash(_: Hash<32>) {}
