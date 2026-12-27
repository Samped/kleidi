use soroban_sdk::{
    xdr::ToXdr, Address, Bytes, BytesN, Env, IntoVal, Symbol, TryFromVal, Val, Vec,
};

pub const DOMAIN: &[u8] = b"kleidi-v1";
pub const PUBLIC_KEY_LEN: u32 = 1952;
pub const SIGNATURE_LEN: u32 = 3309;

pub fn address_strkey_bytes(address: &Address) -> Bytes {
    address.to_string().to_bytes()
}

fn append_address(buf: &mut Bytes, address: &Address) {
    buf.append(&address_strkey_bytes(address));
}

pub fn key_hash(env: &Env, public_key: &Bytes) -> BytesN<32> {
    env.crypto().sha256(public_key).into()
}

pub fn intent_xdr(
    env: &Env,
    token: &Address,
    from: &Address,
    to: &Address,
    amount: i128,
) -> Bytes {
    let mut vals: Vec<Val> = Vec::new(env);
    vals.push_back(token.to_val());
    vals.push_back(Symbol::new(env, "transfer").into_val(env));
    vals.push_back(from.to_val());
    vals.push_back(to.to_val());
    vals.push_back(amount.into_val(env));
    vals.to_xdr(env)
}

pub fn intent_hash(
    env: &Env,
    token: &Address,
    from: &Address,
    to: &Address,
    amount: i128,
) -> BytesN<32> {
    env.crypto()
        .sha256(&intent_xdr(env, token, from, to, amount))
        .into()
}

pub fn deposit_intent_hash(
    env: &Env,
    pool: &Address,
    vault: &Address,
    commitment: &BytesN<32>,
) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, b"kleidi-deposit");
    preimage.append(&address_strkey_bytes(pool));
    preimage.append(&address_strkey_bytes(vault));
    preimage.append(&Bytes::from(commitment.clone()));
    env.crypto().sha256(&preimage).into()
}

fn append_u32(buf: &mut Bytes, value: u32) {
    buf.extend_from_array(&value.to_be_bytes());
}

fn append_u64(buf: &mut Bytes, value: u64) {
    buf.extend_from_array(&value.to_be_bytes());
}

pub fn payment_message(
    env: &Env,
    vault: &Address,
    lane_id: u32,
    step: u64,
    signature_payload: &BytesN<32>,
    next_key_hash: &BytesN<32>,
    intent_hash: &BytesN<32>,
) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, DOMAIN);
    preimage.append(&Bytes::from(env.ledger().network_id()));
    append_address(&mut preimage, vault);
    append_u32(&mut preimage, lane_id);
    append_u64(&mut preimage, step);
    preimage.append(&Bytes::from(signature_payload.clone()));
    preimage.append(&Bytes::from(next_key_hash.clone()));
    preimage.append(&Bytes::from(intent_hash.clone()));
    env.crypto().sha256(&preimage).into()
}

pub fn owner_message(
    env: &Env,
    vault: &Address,
    domain: &[u8],
    nonce: u64,
    extra: Option<&Bytes>,
) -> BytesN<32> {
    let mut preimage = Bytes::from_slice(env, domain);
    preimage.append(&Bytes::from(env.ledger().network_id()));
    append_address(&mut preimage, vault);
    append_u64(&mut preimage, nonce);
    if let Some(extra) = extra {
        preimage.append(extra);
    }
    env.crypto().sha256(&preimage).into()
}

pub fn address_from_val(env: &Env, val: Val) -> Address {
    Address::try_from_val(env, &val).unwrap()
}

pub fn i128_from_val(env: &Env, val: Val) -> i128 {
    i128::try_from_val(env, &val).unwrap()
}
