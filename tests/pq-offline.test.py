"""Offline SDK regression. Requires bittensor==11.3.8 and trusted live metadata.
Run: python tests/pq-offline.test.py METADATA_FILE SPEC_VERSION TX_VERSION NETWORK
No network, wallet files, balances or transaction submissions are used.
"""
import copy
import hashlib
import importlib.util
import os
from pathlib import Path
import sys
import tempfile

from bittensor._transport.codec import RuntimeCodec
from bittensor._transport.contract import HashedSigningSnapshot
from bittensor.mldsa_signing import prepare_pq_extrinsic, attach_pq_proof
from bittensor.sp_core import Keypair, CRYPTO_MLDSA65_FIXED, CRYPTO_FALCON512, CRYPTO_FALCON1024, CRYPTO_MLDSA65, CRYPTO_FALCON512_HASHED, CRYPTO_FALCON1024_HASHED

spec = importlib.util.spec_from_file_location("pq_offline", Path(__file__).parents[1] / "scripts/pq-offline.py")
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)
metadata = Path(sys.argv[1]).read_bytes()
codec = RuntimeCodec(metadata, spec_version=int(sys.argv[2]), transaction_version=int(sys.argv[3]))
network = sys.argv[4]
call = codec.compose_call("System", "remark_with_event", {"remark": b"Disposable offline PQ test"})
expected = helper.call_hash(call.data)


def rejects(fn):
    try:
        fn()
    except (ValueError, TypeError):
        return
    raise AssertionError("Expected rejection")


for scheme in (CRYPTO_MLDSA65_FIXED, CRYPTO_FALCON512, CRYPTO_FALCON1024, CRYPTO_MLDSA65, CRYPTO_FALCON512_HASHED, CRYPTO_FALCON1024_HASHED):
    key = Keypair.create_from_seed(os.urandom(32), crypto_type=scheme)
    descriptor = bytes(key.hashed_descriptor)
    # Synthetic authority for an offline-only test, not evidence of registration/funding.
    generation = 3 if scheme in (CRYPTO_MLDSA65, CRYPTO_FALCON512_HASHED, CRYPTO_FALCON1024_HASHED) else 0
    commitment = bytes(key.at_generation(generation).hashed_current_commitment)
    authority = HashedSigningSnapshot("0x" + "ab" * 32, key.ss58_address, scheme, descriptor, generation, commitment, 0)
    request = prepare_pq_extrinsic(codec, call, authority, era={"period": 128, "current": 100},
                                  genesis_hash=helper.NETWORKS[network], era_block_hash="0x" + "cd" * 32)
    value = request.to_dict()
    result = helper.sign_request(value, network=network, expected_call_hash=expected, codec=codec, keypair=key)
    if generation:
        wrong_authority = copy.deepcopy(value)
        wrong_authority["authority"]["generation"] += 1
        rejects(lambda: helper.sign_request(wrong_authority, network=network, expected_call_hash=expected, codec=codec, keypair=key))
        assert bytes(key.hashed_current_commitment) == bytes(key.at_generation(0).hashed_current_commitment), "Signing must not rewrite the root wallet state"
    proof = helper.proof_for(value, result)
    signed = attach_pq_proof(codec, request, proof)
    assert signed.extrinsic_hash == result["extrinsicHash"]
    decoded = codec._rt.decode_extrinsic(signed.data)
    assert decoded is not None
    rejects(lambda: helper.load_request(value, network, "0x" + "00" * 32))
    rejects(lambda: helper.load_request(value, "test" if network == "finney" else "finney", expected))
    wrong = copy.deepcopy(value)
    wrong["unsigned"]["nonce"] += 1
    rejects(lambda: helper.proof_for(wrong, result))
    wrong = copy.deepcopy(value)
    wrong["unsigned"]["tip"] = 1
    rejects(lambda: helper.load_request(wrong, network, expected))
    wrong = copy.deepcopy(value)
    wrong["unsigned"]["era"] = "00"
    rejects(lambda: helper.load_request(wrong, network, expected))
    tampered = bytes([proof[0] ^ 1]) + proof[1:]
    rejects(lambda: attach_pq_proof(codec, request, tampered))
    print(f"PASS native PQ type {scheme}: verified {len(proof)}-byte proof, {len(signed.data)}-byte extrinsic; tampering rejected")
    del key

with tempfile.TemporaryDirectory() as directory:
    path = Path(directory) / "value.json"
    helper.write_json(path, {"public": True})
    try:
        helper.write_json(path, {"overwrite": True})
    except FileExistsError:
        pass
    else:
        raise AssertionError("Must not overwrite signing files")
    path.write_text('{"a":1,"a":2}')
    rejects(lambda: helper.read_json(path))
    rejects(lambda: helper.trusted_codec(request, sys.argv[1], "00" * 32))
    assert helper.trusted_codec(request, sys.argv[1], hashlib.sha256(metadata).hexdigest()).spec_version == request.spec_version
print("PASS file binding, chain/call/era validation, duplicate fields, metadata hash and non-overwrite safeguards")
