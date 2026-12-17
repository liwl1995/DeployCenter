set -Eeuo pipefail
if [ "${1:-}" != execute ]; then
  dc_verify
  [ "$(dc_value "$JOB/state")" = LAUNCHING ]
  dc_file "$JOB/output.log"
  umask 077
  (set -C; printf '%s %s %s\n' "$$" "$(dc_proc "$$")" "$(cat /proc/sys/kernel/random/boot_id)" > "$JOB/pid")
  # 子进程写完步骤、Docker 日志和终态后退出。只有监督进程能公开最终 state。
  bash "$JOB/runner.sh" execute > "$JOB/output.log" 2>&1 < /dev/null
  result="$(dc_value "$JOB/state.next")"
  dc_terminal "$result"
  mv -f -- "$JOB/state.next" "$JOB/state"
  exit 0
fi
dc_verify
dc_file "$JOB/preflight"
dc_file "$JOB/pid"
printf '%s %s %s\n' "$$" "$(dc_proc "$$")" "$(cat /proc/sys/kernel/random/boot_id)" >> "$JOB/pid"
source "$JOB/preflight"
critical=0; restart_baseline="$INITIAL_RESTARTS"; current=verify
now_ms() { local value; value="$(date +%s%3N 2>/dev/null || true)"; if [[ "$value" =~ ^[0-9]{13}$ ]]; then printf '%s' "$value"; else printf '%s000' "$(date +%s)"; fi; }
event() { printf '%s\t%s\t%s\t%s\n' "$(now_ms)" "$1" "$2" "$3" >> "$JOB/journal"; }
# 只追踪由应用生成的参数，自定义脚本和探测地址只记录用途。
command_event() {
  local source="$1" rendered
  shift
  printf -v rendered '%q ' "$@"
  printf '%s\tCOMMAND\t%s\t%s\t%s\n' "$(now_ms)" "$current" "$source" "${rendered% }" >> "$JOB/journal" || :
}
notice() { printf '%s\tDETAIL\t%s\t%s\n' "$(now_ms)" "$current" "$1" >> "$JOB/journal" || :; }
begin_step() {
  local offset
  offset="$(stat -c%s -- "$JOB/output.log" 2>/dev/null)" || offset=''
  printf '%s\tSTEP\t%s\tSTART\t%s\n' "$(now_ms)" "$current" "$offset" >> "$JOB/journal"
}
state() { (set -C; printf '%s' "$1" > "$JOB/state.next") && mv -f -- "$JOB/state.next" "$JOB/state"; }
finish() { (set -C; printf '%s' "$1" > "$JOB/state.next"); }
hash_file() { case "$algorithm" in sha256sum) sha256sum -- "$1" | awk '{print $1}';; shasum) shasum -a 256 -- "$1" | awk '{print $1}';; openssl) openssl dgst -sha256 "$1" | awk '{print $NF}';; none) printf '';; esac; }
hash_stream() { case "$algorithm" in sha256sum) sha256sum | awk '{print $1}';; shasum) shasum -a 256 | awk '{print $1}';; openssl) openssl dgst -sha256 | awk '{print $NF}';; *) return 1;; esac; }
verify_file() {
  command_event remote stat -c%s -- "$1"
  [ "$(stat -c%s -- "$1")" = "$2" ] || { printf '校验失败：文件大小与记录不一致\n' >&2; return 1; }
  if [ "$algorithm" != none ]; then
    case "$algorithm" in
      sha256sum) command_event remote sha256sum -- "$1" ;;
      shasum) command_event remote shasum -a 256 -- "$1" ;;
      openssl) command_event remote openssl dgst -sha256 "$1" ;;
    esac
    [ "$(hash_file "$1")" = "$3" ] || { printf '校验失败：SHA-256 与记录不一致\n' >&2; return 1; }
  fi
}
verify_upload() {
  verify_file "$STAGE" "$NEW_SIZE" "$NEW_HASH" || return 1
  if [ "$algorithm" = none ]; then notice '已确认仅按文件大小校验'; else notice '远端文件大小与 SHA-256 均一致'; fi
}
check_cancel() { if [ "$critical" = 0 ] && [ -f "$JOB/cancel" ]; then event STATE task CANCELLED; finish CANCELLED; exit 0; fi; }
step() { check_cancel; current="$1"; shift; begin_step; "$@"; event STEP "$current" OK; }
skip() { check_cancel; current="$1"; event STEP "$current" SKIP; }
run_custom() { timeout "$COMMAND_TIMEOUT" bash -c "$1"; }
verify_schedule_baseline() {
  if [ -n "${SCHEDULE_BASELINE:-}" ]; then
    actual=absent
    if [ -f "$JAR" ]; then actual="$(hash_file "$JAR")"; fi
    [ "$actual" = "$SCHEDULE_BASELINE" ] || { printf 'SCHEDULE_CHANGED: 停服前线上版本已变化，已阻止切换\n' >&2; return 1; }
  fi
}
stop_service() {
  verify_schedule_baseline
  if [ "$MODE" = docker ]; then
    command_event remote timeout "$COMMAND_TIMEOUT" docker stop --time 30 "$CONTAINER"
    timeout "$COMMAND_TIMEOUT" docker stop --time 30 "$CONTAINER"
  elif [ "$old_exists" = 1 ] && [ -n "$STOP_CMD" ]; then
    notice '执行目标配置的停止命令'
    # 仅外层 timeout 负责报告超时，内层脚本退出码单独传回，保留命令原始输出。
    local code result
    if { result="$(timeout -k 2 "$COMMAND_TIMEOUT" bash -c 'bash -c "$1" >&3 3>&-; printf "%s" "$?"' _ "$STOP_CMD")"; } 3>&1; then
      code="$result"
    else
      code=$?
      printf '停止命令超时或执行器异常（退出码 %s），已阻止替换\n' "$code" >&2
      return "$code"
    fi
    case "$code" in
      0) return 0 ;;
      126|127) printf '停止命令不可执行、未找到或脚本返回保留退出码 %s，已阻止替换\n' "$code" >&2; return "$code" ;;
      ''|*[!0-9]*) printf '无法核实停止命令结果，已阻止替换\n' >&2; return 1 ;;
    esac
    if [ "$code" -ge 128 ] || [ "$STOP_WARNING" != 1 ]; then return "$code"; fi
    printf '停止命令返回非零（退出码 %s），按配置记录警告并继续\n' "$code"
  fi
}
start_service() {
  if [ "$MODE" = docker ]; then
    command_event remote timeout "$COMMAND_TIMEOUT" docker start "$CONTAINER"
    timeout "$COMMAND_TIMEOUT" docker start "$CONTAINER"
    restart_baseline="$(timeout "$COMMAND_TIMEOUT" docker inspect -f '{{.RestartCount}}' "$CONTAINER")"
  else
    notice '执行目标配置的启动或重启命令'
    run_custom "${RESTART_CMD:-$START_CMD}"
  fi
}
container_hash() { local expected="$1" actual; command_event container sha256sum -- "$CONTAINER_JAR"; actual="$(timeout "$COMMAND_TIMEOUT" docker exec "$CONTAINER" sh -c 'command -v sha256sum >/dev/null || { printf "容器内缺少 sha256sum，不能完成最终校验\n" >&2; exit 1; }; sha256sum -- "$1"' _ "$CONTAINER_JAR" | awk '{print $1}')" || return 1; [ "$actual" = "$expected" ] || { printf '容器内 JAR 哈希不一致：expected=%s actual=%s\n' "$expected" "$actual" >&2; return 1; }; }
stability() {
  local start stamp running restarts health limit result
  start="$(date +%s)"
  # 观察窗口独立计时，最多额外等待一次命令超时，避免 starting 无限等待。
  while :; do
    limit=$((STABILITY_SECONDS + COMMAND_TIMEOUT - ($(date +%s) - start)))
    [ "$limit" -gt 0 ] || { printf '容器稳定性观察超时\n' >&2; return 1; }
    if [ "$limit" -gt "$COMMAND_TIMEOUT" ]; then limit="$COMMAND_TIMEOUT"; fi
    result="$(timeout -k 2 "$limit" docker inspect -f '{{.State.Running}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$CONTAINER")" || return "$?"
    read -r running restarts health <<< "$result"
    [ "$running" = true ] && [ "$restarts" = "$restart_baseline" ] && { [ "$HEALTH_TYPE" != none ] || [ "$health" != unhealthy ]; } || return 1
    stamp=$(($(date +%s) - start))
    if [ "$stamp" -ge "$STABILITY_SECONDS" ] && { [ "$HEALTH_TYPE" != none ] || [ "$health" = none ] || [ "$health" = healthy ]; }; then return 0; fi
    sleep 1
  done
}
# 应用健康有独立启动窗口，不能被单条命令超时或旧重试次数提前截断。
container_ready() {
  [ "$MODE" != docker ] && return 0
  local status running restarts result remaining limit
  remaining=$((deadline - $(date +%s))); [ "$remaining" -gt 0 ] || return 1
  limit="$HEALTH_TIMEOUT"; [ "$remaining" -ge "$limit" ] || limit="$remaining"
  result="$(timeout "$limit" docker inspect -f '{{.State.Running}} {{.RestartCount}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$CONTAINER")" || return 1
  read -r running restarts status <<< "$result"
  [ "$running" = true ] && [ "$restarts" -eq "$restart_baseline" ] && { [ "$status" = none ] || [ "$status" = healthy ]; }
}
health_check() {
  local attempt=0 code remaining limit deadline
  if [ "$HEALTH_DELAY" -gt 0 ]; then printf '启动等待 %s 秒后开始健康检查\n' "$HEALTH_DELAY"; sleep "$HEALTH_DELAY"; fi
  printf '开始应用健康探测\n'
  deadline=$(( $(date +%s) + HEALTH_WINDOW ))
  if [ "$HEALTH_LOCATION" = local ] && { [ "$HEALTH_TYPE" = http ] || [ "$HEALTH_TYPE" = tcp ]; }; then
    rm -f -- "$JOB/local-health"; state AWAITING_LOCAL
    # 为引擎轮询和结果写回留出传输余量，实际本机探测仍受 HEALTH_WINDOW 限制。
    while [ ! -f "$JOB/local-health" ]; do [ "$(date +%s)" -lt "$((deadline + 30))" ] || return 1; sleep 1; done
    [ "$(cat "$JOB/local-health")" = PASS ] || return 1
    while ! container_ready; do
      [ "$(date +%s)" -lt "$deadline" ] || return 1
      sleep 1
    done
    return 0
  fi
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if [ "$HEALTH_BY_WINDOW" != 1 ] && [ "$attempt" -ge "$HEALTH_RETRIES" ]; then break; fi
    attempt=$((attempt + 1)); remaining=$((deadline - $(date +%s))); limit="$HEALTH_TIMEOUT"
    [ "$remaining" -gt 0 ] || break
    [ "$remaining" -ge "$limit" ] || limit="$remaining"
    if [ "$HEALTH_TYPE" = http ]; then
      if [ "$attempt" = 1 ]; then printf '执行 HTTP GET 探测\n'; fi
      if code="$(curl --request GET --silent --show-error --max-time "$limit" -o /dev/null -w '%{http_code}' "$HEALTH_VALUE")"; then
        printf 'HTTP GET 返回 %s（仅 2xx 通过）\n' "$code"
        if [[ "$code" =~ ^2[0-9][0-9]$ ]] && container_ready; then
          printf '第 %s 次探测 · HTTP GET %s · 通过\n' "$attempt" "$code"
          return 0
        fi
      fi
    elif [ "$HEALTH_TYPE" = tcp ]; then
      if timeout "$limit" bash -c 'exec 3<>"/dev/tcp/$1/$2"' _ "$TCP_HOST" "$TCP_PORT" && container_ready; then return 0; fi
    elif [ "$HEALTH_TYPE" = command ]; then
      if timeout "$limit" bash -c "$HEALTH_VALUE" && container_ready; then return 0; fi
    else return 0; fi
    printf '健康检查第 %s 次尚未就绪，继续等待\n' "$attempt"
    remaining=$((deadline - $(date +%s)))
    [ "$remaining" -gt 0 ] || break
    if [ "$HEALTH_BY_WINDOW" != 1 ] && [ "$attempt" -ge "$HEALTH_RETRIES" ]; then break; fi
    if [ "$remaining" -lt "$HEALTH_INTERVAL" ]; then sleep "$remaining"; else sleep "$HEALTH_INTERVAL"; fi
  done
  printf '健康检查等待结束，应用仍未就绪\n'; return 1
}
backup_old() {
  [ ! -e "$BACKUP" ] && [ ! -L "$BACKUP" ] || return 1
  command_event remote cp -p -- "$JAR" "$BACKUP"
  cp -p -- "$JAR" "$BACKUP" || return 1
  verify_file "$BACKUP" "$old_size" "$old_hash" || return 1
  event BACKUP "$old_size" "${old_hash:-none}"
}
failure() {
  local code="$1"; trap - ERR; set +e
  printf '%s\tSTEP\t%s\tFAIL\t%s\n' "$(now_ms)" "$current" "$code" >> "$JOB/journal"
  printf '步骤 %s 执行失败（退出码 %s）\n' "$current" "$code" >&2
  printf '未自动回滚。请核实运行状态；如需恢复备份，请在部署中心确认回滚。\n'
  if [ "$MODE" = docker ]; then printf '\n=== 失败时容器最近 200 行 ===\n'; timeout "$COMMAND_TIMEOUT" docker logs --tail 200 "$CONTAINER" 2>&1 || true; fi
  finish FAILED
  exit 0
}
trap 'failure "$?"' ERR
trap 'printf 1 > "$JOB/cancel"' TERM INT
state RUNNING
cd -- "$DIR"
[ "$(cat "$LOCK/owner")" = "$OWNER" ]
if [ "$MODE" = docker ]; then [ "$(timeout "$COMMAND_TIMEOUT" docker inspect -f '{{.Id}}' "$CONTAINER")" = "$CONTAINER_ID" ]; fi
dc_dir "$JOB"
[ "$(stat -c%d -- "$DIR")" = "$(stat -c%d -- "$JOB")" ]
dc_file "$STAGE"
step verify verify_upload
if [ "$old_exists" = 1 ]; then verify_file "$JAR" "$old_size" "$old_hash"; else [ ! -e "$JAR" ]; fi
if [ "$BACKUP_ENABLED" = 1 ] && [ "$old_exists" = 1 ]; then step backup backup_old; else skip backup; fi
# 元数据在停服前设置，权限错误不能把线上服务提前停掉。
prepare_metadata() {
if [ "$old_exists" = 1 ]; then
  chmod "$old_mode" "$STAGE"
  owner="$(stat -c%u:%g -- "$JAR")"; current_owner="$(stat -c%u:%g -- "$STAGE")"
  if [ "$owner" != "$current_owner" ]; then chown "$owner" "$STAGE"; fi
else chmod 644 "$STAGE"; fi
}
step permissions prepare_metadata
verify_schedule_baseline
check_cancel; critical=1
if [ "$MODE" = jar ] && [ "$old_exists" = 0 ]; then skip stop; else step stop stop_service; fi
current=replace; begin_step; command_event remote mv -f -- "$STAGE" "$JAR"; mv -f -- "$STAGE" "$JAR"; event STEP replace OK
enable_executable() { command_event remote chmod +x "$JAR"; chmod +x "$JAR"; }
if [ "$MODE" = jar ] && [ "$CHMOD_EXECUTABLE" = 1 ]; then step chmod enable_executable; fi
step start start_service
if [ "$MODE" = docker ]; then step containerHash container_hash "$NEW_HASH"; step stability stability; fi
if [ "$HEALTH_TYPE" = none ]; then skip health; finish UNVERIFIED; else step health health_check; finish SUCCESS; fi
