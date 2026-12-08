#!/usr/bin/env python3
"""Native PQ signed-file handoff using released Bittensor SDK 11.3.8.

Only `sign` opens a local keyfile. `prepare` and `submit` need no private key.
Use the signer computer offline; never transfer its wallet directory.
"""
import argparse
import asyncio
import hashlib
import json
from pathlib import Path

NETWORKS = {
    "finney": "0x2f0555cc76fc2840a25a6ea3b9637146806f1f44b090c175ffde2a7e5ab36c03",
    "test": "0x8f9cf856bf558a14440e75569c9e58594757048d7b3a84b5d25f6bd978263105",
}
MAX_FILE = 40 * 1024 * 1024
PROOF_FORMAT = "tensor-safe/pq-proof/1"


def read_json(path):
    file = Path(path)
    if file.stat().st_size > MAX_FILE:
        raise ValueError("Signing file exceeds 40 MB")
    def unique(pairs):
        out = {}
        for key, value in pairs:
            if key in out:
                raise ValueError("Duplicate JSON field")
            out[key] = value
        return out
    return json.loads(file.read_text(), object_pairs_hook=unique)


def write_json(path, value):
    # Never overwrite a prior signing request, proof or wallet file.
    with Path(path).open("x") as file:
        Path(path).chmod(0o600)
        json.dump(value, file, indent=2)
        file.write("\n")


def hex_bytes(value, length=None):
    if not isinstance(value, str) or not value.startswith("0x") or len(value) % 2:
        raise ValueError("Expected 0x-prefixed bytes")
    result = bytes.fromhex(value[2:])
    if length is not None and len(result) != length:
        raise ValueError(f"Expected {length} bytes")
    return result


def call_hash(data):
    return "0x" + hashlib.blake2b(data, digest_size=32).hexdigest()


def request_hash(request):
    return hashlib.sha256(json.dumps(request, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def load_request(value, network, expected_call_hash):
    from bittensor.mldsa_signing import PreparedPqExtrinsic
    request = PreparedPqExtrinsic.from_dict(value)
    unsigned = request.unsigned
    if unsigned.genesis_hash != NETWORKS[network]:
        raise ValueError("Prepared request is for another network")
    hex_bytes(expected_call_hash, 32)
    if call_hash(unsigned.call_data) != expected_call_hash:
        raise ValueError("Call differs from independently reviewed hash")
    if unsigned.tip != 0 or unsigned.tip_asset_id is not None:
        raise ValueError("This workflow requires a zero tip in the native fee asset")
    era = unsigned.era
    if not isinstance(era, dict) or set(era) != {"period", "current"}:
        raise ValueError("A bounded mortal signing request is required")
    period = era["period"]
    if type(period) is not int or period < 4 or period > 256 or period & (period - 1):
        raise ValueError("Signing era must be a power of two from 4 through 256 blocks")
    return request


def trusted_codec(request, metadata_path, expected_sha256):
    from bittensor._transport.codec import RuntimeCodec
    path = Path(metadata_path)
    if path.stat().st_size > MAX_FILE:
        raise ValueError("Metadata file is too large")
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != expected_sha256:
        raise ValueError("Metadata differs from independently trusted SHA-256")
    codec = RuntimeCodec(raw, spec_version=request.unsigned.spec_version,
                         transaction_version=request.unsigned.transaction_version)
    versions = codec.constant("System", "Version")
    if (versions["spec_version"], versions["transaction_version"]) != (codec.spec_version, codec.transaction_version):
        raise ValueError("Version differs from trusted metadata")
    return codec


def sign_request(value, *, network, expected_call_hash, codec, keypair):
    from bittensor.mldsa_signing import sign_prepared_pq, attach_pq_proof
    request = load_request(value, network, expected_call_hash)
    proof = sign_prepared_pq(request, keypair, codec=codec,
                             expected_genesis_hash=NETWORKS[network])
    signed = attach_pq_proof(codec, request, proof)
    return {"format": PROOF_FORMAT, "requestSha256": request_hash(value),
            "proof": "0x" + bytes(proof).hex(), "extrinsicHash": signed.extrinsic_hash}


def proof_for(value, proof):
    if not isinstance(proof, dict) or set(proof) != {"format", "requestSha256", "proof", "extrinsicHash"}:
        raise ValueError("Unsupported proof envelope")
    if proof["format"] != PROOF_FORMAT or proof["requestSha256"] != request_hash(value):
        raise ValueError("Proof belongs to a different request")
    hex_bytes(proof["extrinsicHash"], 32)
    raw = hex_bytes(proof["proof"])
    if not 1 <= len(raw) <= 64 * 1024:
        raise ValueError("Invalid native proof length")
    return raw


async def prepare(args):
    from bittensor import Client
    from bittensor._transport.contract import CallBytes
    from bittensor.sp_core import Keypair, ss58_decode
    handoff = read_json(args.handoff)
    fields = {"format", "network", "genesisHash", "signer", "callHex", "callHash", "specVersion"}
    if not isinstance(handoff, dict) or set(handoff) != fields or handoff["format"] != "tensor-safe/pq-handoff/1":
        raise ValueError("Unsupported web handoff")
    network = handoff["network"]
    if network not in NETWORKS or handoff["genesisHash"] != NETWORKS[network]:
        raise ValueError("Unknown chain identity")
    if type(handoff["specVersion"]) is not int or not 0 <= handoff["specVersion"] < 2**32:
        raise ValueError("Invalid runtime version")
    data = hex_bytes(handoff["callHex"])
    if call_hash(data) != handoff["callHash"]:
        raise ValueError("Handoff call hash mismatch")
    descriptor = hex_bytes(args.descriptor, 66)
    public = Keypair.from_hashed_descriptor(descriptor)
    if bytes(ss58_decode(public.ss58_address)) != bytes(ss58_decode(handoff["signer"])):
        raise ValueError("Descriptor does not belong to the reviewed signer")
    async with Client(network) as client:
        request = await client.prepare_pq_call(CallBytes(data, handoff["specVersion"]), descriptor=descriptor, period=128)
        if request.unsigned.spec_version != handoff["specVersion"]:
            raise ValueError("Runtime changed: rebuild the web proposal")
        value = request.to_dict()
        load_request(value, network, handoff["callHash"])
        # SDK 11.3.8 exposes metadata through its transport runtime cache.
        codec = await client._substrate.raw._runtimes.codec_at(request.authority.block_hash)
        raw = codec.metadata_bytes
        with Path(args.metadata_out).open("xb") as file:
            file.write(raw)
        write_json(args.out, value)
        print(json.dumps({"request": args.out, "metadata": args.metadata_out,
                          "metadataSha256": hashlib.sha256(raw).hexdigest(),
                          "callHash": handoff["callHash"], "network": network,
                          "signer": request.address, "nonce": request.unsigned.nonce,
                          "era": request.unsigned.era}, indent=2))


async def submit(args):
    from bittensor import Client
    from bittensor.sp_core import verify_mldsa_authorization
    value = read_json(args.request)
    request = load_request(value, args.network, args.expected_call_hash)
    envelope = read_json(args.proof)
    proof = proof_for(value, envelope)
    authority = request.authority
    if not verify_mldsa_authorization(proof, request.payload, authority.descriptor,
                                      authority.generation, authority.commitment):
        raise ValueError("Proof signature is invalid")
    print(f"Submit to {args.network}: {args.expected_call_hash} signed by {request.address}")
    if input("Type the full call hash to broadcast: ").strip() != args.expected_call_hash:
        raise ValueError("Broadcast cancelled")
    async with Client(args.network) as client:
        # The SDK checks current finalized authority, nonce and runtime again.
        signed = await client._substrate.raw.attach_mldsa_proof(request, proof)
        if signed.extrinsic_hash != envelope["extrinsicHash"]:
            raise ValueError("Signed transaction differs from offline review")
        result = await client.submit_signature(request, proof, wait_for_finalization=True)
        print(json.dumps({**result.to_dict(), "extrinsicHash": signed.extrinsic_hash}, indent=2))
        result.raise_for_failure()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    online = commands.add_parser("prepare", help="Online: create a native PQ request from the web handoff")
    online.add_argument("--handoff", required=True)
    online.add_argument("--descriptor", required=True, help="Public 66-byte descriptor, hex; never a seed")
    online.add_argument("--out", required=True)
    online.add_argument("--metadata-out", required=True)
    for name in ("sign", "submit"):
        sub = commands.add_parser(name)
        sub.add_argument("--request", required=True)
        sub.add_argument("--network", choices=NETWORKS, required=True)
        sub.add_argument("--expected-call-hash", required=True)
        if name == "sign":
            sub.add_argument("--metadata", required=True)
            sub.add_argument("--metadata-sha256", required=True, help="Independently trusted metadata hash")
            sub.add_argument("--wallet", required=True)
            sub.add_argument("--wallet-path", required=True)
            sub.add_argument("--out", required=True)
        else:
            sub.add_argument("--proof", required=True)
    args = parser.parse_args()
    if args.command == "prepare":
        asyncio.run(prepare(args))
    elif args.command == "submit":
        asyncio.run(submit(args))
    else:
        from bittensor import Wallet
        value = read_json(args.request)
        request = load_request(value, args.network, args.expected_call_hash)
        codec = trusted_codec(request, args.metadata, args.metadata_sha256)
        print(json.dumps({"network": args.network, "signer": request.address,
                          "callHash": args.expected_call_hash,
                          "decodedCall": codec._rt.decode_call(request.unsigned.call_data),
                          "nonce": request.unsigned.nonce, "era": request.unsigned.era}, indent=2, default=str))
        if input("Type the full call hash to sign offline: ").strip() != args.expected_call_hash:
            raise ValueError("Signing cancelled")
        wallet = Wallet(name=args.wallet, path=args.wallet_path)
        write_json(args.out, sign_request(value, network=args.network,
                   expected_call_hash=args.expected_call_hash, codec=codec, keypair=wallet.coldkey))
        print(f"Wrote proof to {args.out}; transfer only this file back to the online machine.")


if __name__ == "__main__":
    main()
