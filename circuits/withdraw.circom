pragma circom 2.1.6;

include "../node_modules/circomlib/circuits/poseidon.circom";

// Private pool withdraw: prove an unspent note is in the tree.
// The nullifier is bound to recipient and amount so a proof cannot be reused
// for a different payout.
template Withdraw(levels) {
    signal input secret;
    signal input nullifierSecret;
    signal input pathElements[levels];
    signal input pathIndices[levels];

    signal input root;
    signal input nullifierHash;
    signal input recipient;
    signal input amount;

    component commitHasher = Poseidon(2);
    commitHasher.inputs[0] <== secret;
    commitHasher.inputs[1] <== nullifierSecret;

    component nullHasher = Poseidon(3);
    nullHasher.inputs[0] <== nullifierSecret;
    nullHasher.inputs[1] <== recipient;
    nullHasher.inputs[2] <== amount;
    nullifierHash === nullHasher.out;

    component hashers[levels];
    signal hashes[levels + 1];
    hashes[0] <== commitHasher.out;

    for (var i = 0; i < levels; i++) {
        pathIndices[i] * (pathIndices[i] - 1) === 0;
        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== hashes[i] + pathIndices[i] * (pathElements[i] - hashes[i]);
        hashers[i].inputs[1] <== pathElements[i] + pathIndices[i] * (hashes[i] - pathElements[i]);
        hashes[i + 1] <== hashers[i].out;
    }

    root === hashes[levels];
}

component main {public [root, nullifierHash, recipient, amount]} = Withdraw(8);
