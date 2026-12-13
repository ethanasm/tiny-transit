#!/bin/zsh
# usage: gen.sh OUT PROMPT_FILE WIDTH HEIGHT IMAGE...   Runs one mflux edit with a memory watchdog. SEED (env) sets the seed, default 42.
out=$1; pf=$2; w=$3; h=$4; shift 4
uvx --from mflux mflux-generate-flux2-edit --model flux2-klein-4b -q 8 --image-paths "$@" --prompt "$(cat $pf)" --steps 4 --guidance 1.0 --seed ${SEED:-42} --width $w --height $h --mlx-cache-limit-gb 4 --output $out > ${out%.png}.log 2>&1 &
pid=$!; s=$(date +%s); low=100
while kill -0 $pid 2>/dev/null; do
  free=$(memory_pressure | tail -1 | grep -o '[0-9]*' | tail -1)
  # No reading counts as too little memory: the watchdog must never fail open.
  if ! [[ "$free" == <-> ]]; then pkill -P $pid; kill $pid; echo "$out KILLED by watchdog: free memory could not be read"; exit 2; fi
  [ "$free" -lt "$low" ] && low=$free
  if [ "$free" -lt 35 ]; then pkill -P $pid; kill $pid; echo "$out KILLED by watchdog at ${free}% free memory"; exit 2; fi
  sleep 1
done
wait $pid; echo "$out exit=$? seconds=$(( $(date +%s) - s )) lowest_free=${low}% $(tr '\r' '\n' < ${out%.png}.log | grep -i 'peak mlx')"
