#!/usr/bin/env bash
# Bandwidth comparison for the per-row architecture (paper Sections 4.5, 6.2).
#
# For each row count N, sum PNG bytes across (header + N row PNGs) produced by
# bench_latency.js, convert each PNG to lossless WebP and lossless AVIF, and
# emit totals and ratios.
#
# Measurement tools (not runtime dependencies of the architecture):
#   - cwebp   from libwebp     (brew install webp)
#   - avifenc from libavif     (brew install libavif)
#
# Input:   eval/results/sample_<N>rows_header.png
#          eval/results/sample_<N>rows_row_<i>.png   (for i in [0, N))
# Output:  TSV table on stdout; human-readable on stderr.
#
# Run:
#   bash eval/bench_bandwidth.sh

set -euo pipefail
cd "$(dirname "$0")/.."

RESULTS=eval/results

if [[ ! -d "$RESULTS" ]] || ! ls "$RESULTS"/sample_*rows_header.png >/dev/null 2>&1; then
  echo "ERROR: No per-row sample PNGs found in $RESULTS." >&2
  echo "Run 'node eval/bench_latency.js' first." >&2
  exit 1
fi

HAVE_CWEBP=0
HAVE_AVIFENC=0
command -v cwebp   >/dev/null 2>&1 && HAVE_CWEBP=1
command -v avifenc >/dev/null 2>&1 && HAVE_AVIFENC=1

echo "# bench_bandwidth per-row"               >&2
echo "# cwebp available:   $HAVE_CWEBP"         >&2
echo "# avifenc available: $HAVE_AVIFENC"       >&2
if [[ $HAVE_CWEBP -eq 0 ]]; then
  echo "# (install: brew install webp)"         >&2
fi
if [[ $HAVE_AVIFENC -eq 0 ]]; then
  echo "# (install: brew install libavif)"      >&2
fi
echo "" >&2

# Enumerate row counts from the header PNG filenames.
ROW_COUNTS=$(ls "$RESULTS"/sample_*rows_header.png 2>/dev/null \
  | sed -E 's|.*/sample_([0-9]+)rows_header\.png|\1|' \
  | sort -n -u)

size_of() {
  stat -f%z "$1" 2>/dev/null || stat -c%s "$1"
}

# For each row count, convert the full set and sum bytes per format.
convert_and_sum() {
  local pattern_dir="$1"
  local format="$2"

  local total=0
  for png in $pattern_dir/*.png; do
    [[ -e "$png" ]] || continue
    local base="${png%.png}"
    local out
    case "$format" in
      webp) out="${base}.webp" ;;
      avif) out="${base}.avif" ;;
    esac
    case "$format" in
      webp) cwebp -lossless -quiet "$png" -o "$out" 2>/dev/null || { echo "0"; return; } ;;
      avif) avifenc --lossless --min 0 --max 0 "$png" "$out" >/dev/null 2>&1 || { echo "0"; return; } ;;
    esac
    local b
    b=$(size_of "$out")
    total=$((total + b))
  done
  echo "$total"
}

printf 'rows\tpng_total_bytes\twebp_total_bytes\twebp_ratio\tavif_total_bytes\tavif_ratio\n'

TMPROOT=$(mktemp -d)
trap 'rm -rf "$TMPROOT"' EXIT

for N in $ROW_COUNTS; do
  # Stage the per-row-count PNG set into a scratch directory so the glob in
  # convert_and_sum catches only the files for this N.
  STAGE="$TMPROOT/N$N"
  mkdir -p "$STAGE"
  cp "$RESULTS/sample_${N}rows_header.png" "$STAGE/"
  for f in "$RESULTS"/sample_${N}rows_row_*.png; do
    [[ -e "$f" ]] || continue
    cp "$f" "$STAGE/"
  done

  png_total=0
  for p in "$STAGE"/*.png; do
    [[ -e "$p" ]] || continue
    b=$(size_of "$p")
    png_total=$((png_total + b))
  done

  webp_total="-"
  webp_ratio="-"
  if [[ $HAVE_CWEBP -eq 1 ]]; then
    webp_total=$(convert_and_sum "$STAGE" webp)
    if [[ "$webp_total" != "0" ]]; then
      webp_ratio=$(awk -v w="$webp_total" -v p="$png_total" 'BEGIN { printf "%.2f", w/p }')
    fi
  fi

  avif_total="-"
  avif_ratio="-"
  if [[ $HAVE_AVIFENC -eq 1 ]]; then
    avif_total=$(convert_and_sum "$STAGE" avif)
    if [[ "$avif_total" != "0" ]]; then
      avif_ratio=$(awk -v a="$avif_total" -v p="$png_total" 'BEGIN { printf "%.2f", a/p }')
    fi
  fi

  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$N" "$png_total" "$webp_total" "$webp_ratio" "$avif_total" "$avif_ratio"
done

echo "" >&2
echo "Ratios < 1.0 mean smaller than PNG. Totals include the header + all row PNGs for that row count." >&2
