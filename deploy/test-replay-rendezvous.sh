#!/usr/bin/env bash
# Run as root under unshare --mount --net --propagation private on a Linux host with TUN.
set -euo pipefail
core=${1:?Path to EasyTier core}
template=${2:?Path to deployed coordinator TOML}
temp=$(mktemp -d)
session=fluent-et-check-$$
# 先结束测试进程，再释放它们占用的临时网络和文件。
cleanup() {
  for ns in "$session-a" "$session-b"; do
    for pid in $(ip netns pids "$ns" 2>/dev/null || true); do kill "$pid" 2>/dev/null || true; done
    ip netns del "$ns" 2>/dev/null || true
  done
  if [ -n "${coord_pid:-}" ]; then kill "$coord_pid" 2>/dev/null || true; fi
  rm -f -- "$temp/coord.toml" "$temp/a.toml" "$temp/b.toml" "$temp/coord.log" "$temp/a.log" "$temp/b.log"
  rmdir -- "$temp"
}
trap cleanup EXIT
ip link set lo up
ip link add lab type bridge
ip addr add 192.0.2.1/24 dev lab
ip link set lab up
for side in a b; do
  ip netns add "$session-$side"
  ip link add "lab-$side" type veth peer name eth0 netns "$session-$side"
  ip link set "lab-$side" master lab up
  ip -n "$session-$side" link set eth0 up
  ip -n "$session-$side" link set lo up
  i=2; if [ "$side" = b ]; then i=3; fi
  ip -n "$session-$side" addr add "192.0.2.$i/24" dev eth0
done

install -m 0600 "$template" "$temp/coord.toml"
"$core" -c "$temp/coord.toml" --console-log-level off >"$temp/coord.log" 2>&1 & coord_pid=$!
sleep 1
kill -0 "$coord_pid"

# 为每轮验证使用不同的组名，避免上轮连接影响结果。
start_pair() {
  local test=$1; local direct=$2; local disabled=$3
  for side in a b; do
    local i=1; if [ "$side" = b ]; then i=2; fi
    cat > "$temp/$side.toml" <<EOF
instance_name = "replay-$side"
ipv4 = "10.214.80.$i/30"
listeners = ["udp://0.0.0.0:0"]
stun_servers = []
stun_servers_v6 = []

[[peer]]
uri = "udp://192.0.2.1:50084"

[network_identity]
network_name = "$session-$test"
network_secret = "different-and-private-test-group"

[flags]
p2p_only = $direct
disable_p2p = $disabled
disable_tcp_hole_punching = true
disable_upnp = true
EOF
    ip netns exec "$session-$side" "$core" -c "$temp/$side.toml" --console-log-level off >"$temp/$side.log" 2>&1 &
    if [ "$side" = a ]; then a_pid=$!; else b_pid=$!; fi
  done
}

# 等两侧虚拟网卡都有地址，再验证它们能否交换数据。
verify_pair() {
  local expected=$1
  for side in a b; do
    local i=1; if [ "$side" = b ]; then i=2; fi
    local seen=false
    for _ in {1..15}; do
      if ip -n "$session-$side" -4 address | grep -q "10.214.80.$i/30"; then seen=true; break; fi
      sleep 1
    done
    if [ "$seen" = false ]; then cat "$temp/$side.log"; return 1; fi
  done
  local connected=false
  for _ in {1..15}; do
    if ip netns exec "$session-a" ping -q -c 1 -W 1 -I 10.214.80.1 10.214.80.2 >/dev/null 2>&1; then
      connected=true; break
    fi
  done
  [ "$connected" = "$expected" ]
}

start_pair direct true false
verify_pair true
echo 'P2P enabled: virtual endpoints exchange packets'
kill "$a_pid" "$b_pid"
wait "$a_pid" "$b_pid" || true

# These clients deliberately allow relayed transport. The server alone must reject data.
start_pair no-direct false true
verify_pair false
echo 'Direct path blocked: server did not relay virtual endpoint traffic'
