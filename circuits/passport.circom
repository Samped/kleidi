pragma circom 2.1.6;

include "../node_modules/circomlib/circuits/poseidon.circom";
include "../node_modules/circomlib/circuits/comparators.circom";
include "../node_modules/circomlib/circuits/bitify.circom";

// Agent passport: prove membership in the issuer tree without revealing
// which commitment is being used. The proof is bound to policy, provider,
// request, and expiry. Money movement stays on ML-DSA.
template Passport(levels) {
    signal input secret;
    signal input expiry;
    signal input pathElements[levels];
    signal input pathIndices[levels];

    signal input root;
    signal input policy;
    signal input provider;
    signal input request;
    signal input now;

    // The commitment stays private. Publishing it would link every use of a passport.
    signal commitment;
    signal output nullifier;

    component commitHasher = Poseidon(3);
    commitHasher.inputs[0] <== secret;
    commitHasher.inputs[1] <== expiry;
    commitHasher.inputs[2] <== policy;
    commitment <== commitHasher.out;

    component nullHasher = Poseidon(3);
    nullHasher.inputs[0] <== secret;
    nullHasher.inputs[1] <== provider;
    nullHasher.inputs[2] <== request;
    nullifier <== nullHasher.out;

    component notExpired = LessEqThan(64);
    notExpired.in[0] <== now;
    notExpired.in[1] <== expiry;
    notExpired.out === 1;

    component hashers[levels];
    signal hashes[levels + 1];
    hashes[0] <== commitment;

    for (var i = 0; i < levels; i++) {
        pathIndices[i] * (pathIndices[i] - 1) === 0;
        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== hashes[i] + pathIndices[i] * (pathElements[i] - hashes[i]);
        hashers[i].inputs[1] <== pathElements[i] + pathIndices[i] * (hashes[i] - pathElements[i]);
        hashes[i + 1] <== hashers[i].out;
    }

    root === hashes[levels];
}

component main {public [root, policy, provider, request, now, expiry]} = Passport(8);
