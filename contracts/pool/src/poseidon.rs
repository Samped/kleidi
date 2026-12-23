use crate::poseidon_constants::{C_T3, C_T4, M_T3, M_T4};
use soroban_sdk::{crypto::bn254::Bn254Fr, BytesN, Env};

fn fr(env: &Env, bytes: &[u8; 32]) -> Bn254Fr {
    Bn254Fr::from_bytes(BytesN::from_array(env, bytes))
}

fn pow5(x: &Bn254Fr) -> Bn254Fr {
    let x2 = x.clone() * x.clone();
    let x4 = x2.clone() * x2;
    x4 * x.clone()
}

fn poseidon(env: &Env, inputs: &[Bn254Fr], c: &[[u8; 32]], m_flat: &[[[u8; 32]; 4]; 4], t: usize) -> Bn254Fr {
    let n_rounds_f = 8usize;
    let n_rounds_p = if t == 3 { 57 } else { 56 };
    let mut state = [Bn254Fr::from_bytes(BytesN::from_array(env, &[0u8; 32])), inputs[0].clone(), inputs.get(1).cloned().unwrap_or_else(|| Bn254Fr::from_bytes(BytesN::from_array(env, &[0u8; 32]))), inputs.get(2).cloned().unwrap_or_else(|| Bn254Fr::from_bytes(BytesN::from_array(env, &[0u8; 32])))];
    let rounds = n_rounds_f + n_rounds_p;
    for r in 0..rounds {
        for i in 0..t {
            state[i] = state[i].clone() + fr(env, &c[r * t + i]);
        }
        if r < n_rounds_f / 2 || r >= n_rounds_f / 2 + n_rounds_p {
            for i in 0..t {
                state[i] = pow5(&state[i]);
            }
        } else {
            state[0] = pow5(&state[0]);
        }
        let mut next = [
            Bn254Fr::from_bytes(BytesN::from_array(env, &[0u8; 32])),
            Bn254Fr::from_bytes(BytesN::from_array(env, &[0u8; 32])),
            Bn254Fr::from_bytes(BytesN::from_array(env, &[0u8; 32])),
            Bn254Fr::from_bytes(BytesN::from_array(env, &[0u8; 32])),
        ];
        for i in 0..t {
            let mut acc = Bn254Fr::from_bytes(BytesN::from_array(env, &[0u8; 32]));
            for j in 0..t {
                acc = acc + (fr(env, &m_flat[i][j]) * state[j].clone());
            }
            next[i] = acc;
        }
        state = next;
    }
    state[0].clone()
}

pub fn hash2(env: &Env, left: &BytesN<32>, right: &BytesN<32>) -> BytesN<32> {
    let inputs = [
        Bn254Fr::from_bytes(left.clone()),
        Bn254Fr::from_bytes(right.clone()),
    ];
    // M_T3 is 3x3; poseidon() indexes m_flat as 4x4. Copy into a 4x4 buffer.
    let mut m = [[[0u8; 32]; 4]; 4];
    for i in 0..3 {
        for j in 0..3 {
            m[i][j] = M_T3[i][j];
        }
    }
    poseidon(env, &inputs, &C_T3, &m, 3).to_bytes()
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn hash3(env: &Env, a: &BytesN<32>, b: &BytesN<32>, c: &BytesN<32>) -> BytesN<32> {
    let inputs = [
        Bn254Fr::from_bytes(a.clone()),
        Bn254Fr::from_bytes(b.clone()),
        Bn254Fr::from_bytes(c.clone()),
    ];
    let mut m = [[[0u8; 32]; 4]; 4];
    for i in 0..4 {
        for j in 0..4 {
            m[i][j] = M_T4[i][j];
        }
    }
    poseidon(env, &inputs, &C_T4, &m, 4).to_bytes()
}

pub fn field_from_label(env: &Env, label: &soroban_sdk::Bytes) -> BytesN<32> {
    let digest: BytesN<32> = env.crypto().sha256(label).into();
    let mut bytes = digest.to_array();
    // Match JS: BigInt(sha256) >> 3, then big-endian field bytes.
    let mut carry = 0u8;
    for b in bytes.iter_mut() {
        let next_carry = *b & 0x07;
        *b = (*b >> 3) | (carry << 5);
        carry = next_carry;
    }
    BytesN::from_array(env, &bytes)
}
