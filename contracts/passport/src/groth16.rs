use soroban_sdk::{
    contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    BytesN, Env, Vec,
};

#[contracttype]
#[derive(Clone)]
pub struct Proof {
    pub a: Bn254G1Affine,
    pub b: Bn254G2Affine,
    pub c: Bn254G1Affine,
}

pub fn verify(env: &Env, proof: &Proof, public_inputs: &Vec<Bn254Fr>) -> bool {
    let vk = crate::vk::verification_key(env);
    if public_inputs.len() + 1 != vk.ic.len() {
        return false;
    }
    let bn = env.crypto().bn254();
    let mut vk_x = vk.ic.get(0).unwrap();
    for i in 0..public_inputs.len() {
        let prod = bn.g1_mul(&vk.ic.get(i + 1).unwrap(), &public_inputs.get(i).unwrap());
        vk_x = bn.g1_add(&vk_x, &prod);
    }
    let neg_a = -proof.a.clone();
    let vp1 = soroban_sdk::vec![env, neg_a, vk.alpha, vk_x, proof.c.clone()];
    let vp2 = soroban_sdk::vec![env, proof.b.clone(), vk.beta, vk.gamma, vk.delta];
    bn.pairing_check(vp1, vp2)
}

pub fn canonical_fr(_env: &Env, bytes: &BytesN<32>) -> Option<Bn254Fr> {
    const MODULUS: [u8; 32] = [
        0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58,
        0x5d, 0x28, 0x33, 0xe8, 0x48, 0x79, 0xb9, 0x70, 0x91, 0x43, 0xe1, 0xf5, 0x93, 0xf0, 0x00,
        0x00, 0x01,
    ];
    if bytes.to_array() >= MODULUS {
        return None;
    }
    Some(Bn254Fr::from_bytes(bytes.clone()))
}
