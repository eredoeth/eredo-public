#!/usr/bin/env bash
# Pins a built site on Pinata as ONE folder and checks that the CID matches the local build.
# Run it yourself in a terminal: bash app/scripts/pin-pinata.sh dist-v2   (V2 release)
#                                bash app/scripts/pin-pinata.sh           (app/dist, V1)
# The Pinata JWT is read without being shown and is never written to disk.
set -euo pipefail

cd "$(dirname "$0")/.."
DIST=${1:-dist}
case "$DIST" in dist) BUILD=build ;; dist-v2) BUILD=build:v2 ;; *) echo "Usage: pin-pinata.sh [dist|dist-v2]" >&2; exit 1 ;; esac
[ -f "$DIST/index.html" ] || { echo "app/$DIST/index.html is missing: run npm run $BUILD first." >&2; exit 1; }
command -v ipfs >/dev/null || { echo "kubo (ipfs) is required: sudo pacman -S kubo" >&2; exit 1; }

# CID expected for this exact build (computed locally, nothing sent anywhere).
# A throwaway repo, so the user's own IPFS setup (if any) is never touched.
export IPFS_PATH; IPFS_PATH=$(mktemp -d)
trap 'rm -rf "$IPFS_PATH"' EXIT
ipfs init --profile=test >/dev/null
EXPECTED=$(ipfs add -r --cid-version=1 --only-hash -Q "$DIST")
echo "CID attendu : $EXPECTED"

read -r -s -p "Collez votre JWT Pinata (il ne s'affiche pas) puis Entrée : " JWT; echo
[ -n "$JWT" ] || { echo "JWT vide." >&2; exit 1; }

# Legacy endpoint: the only Pinata API that accepts a whole folder on the free plan.
# Every file is sent as $DIST/<path>; Pinata returns the CID of that folder.
args=()
while IFS= read -r -d '' f; do
  args+=(-F "file=@$f;filename=$f")
done < <(find "$DIST" -type f -print0 | sort -z)
args+=(-F 'pinataOptions={"cidVersion":1}')
args+=(-F "pinataMetadata={\"name\":\"eredo-site-${EXPECTED: -8}\"}")

echo "Envoi de $(find "$DIST" -type f | wc -l) fichiers…"
RESP=$(curl -sS --fail-with-body -X POST https://api.pinata.cloud/pinning/pinFileToIPFS \
  -H "Authorization: Bearer $JWT" "${args[@]}")
unset JWT

GOT=$(printf '%s' "$RESP" | sed -n 's/.*"IpfsHash":"\([^"]*\)".*/\1/p')
echo "CID Pinata : ${GOT:-<aucun>}"
if [ "$GOT" = "$EXPECTED" ]; then
  echo "OK : Pinata héberge exactement le site construit. Content hash à mettre dans eredo.eth : ipfs://$GOT"
else
  echo "ERREUR : le CID ne correspond pas. Ne l'utilisez pas. Réponse : $RESP" >&2
  exit 1
fi
