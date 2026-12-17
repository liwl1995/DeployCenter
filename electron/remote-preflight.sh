for name in mkdir cp chmod base64 nohup cat dirname rm rmdir sleep chown basename; do
  command -v "$name" >/dev/null || fail "服务器缺少命令 $name。请参照使用说明中的服务器要求。"
done
check_destination
if [ "$MODE" = docker ]; then docker inspect "$CONTAINER" >/dev/null; fi
dc_path "$DIR" || fail '部署目录包含符号链接，或实际路径与配置不一致'
if [ ! -d "$DIR" ]; then [ "$CREATE_DIR" = 1 ] || fail '部署目录不存在，未允许创建'; mkdir -p -- "$DIR"; fi
[ -w "$DIR" ] || fail '部署目录不可写'
[ ! -L "$JAR" ] || fail '目标 JAR 是符号链接，请配置实际文件路径'
if [ -e "$JAR" ]; then [ -f "$JAR" ] && [ -r "$JAR" ] || fail '旧 JAR 不是可读普通文件'; fi
if ! dc_acquire 2>/dev/null; then
  fail '目标已有任务锁。请核实远程工作台，禁止交叉替换。'
fi
claimed=0
cleanup_failure() {
  code=$?
  if [ "$code" != 0 ] && [ "$claimed" = 0 ]; then dc_unlock || true; fi
}
trap cleanup_failure EXIT
shopt -s nullglob dotglob
dc_path "$JOB" || fail '远程工作台包含符号链接'
if [ -e "$JOB" ]; then
  dc_dir "$JOB" || fail '远程工作台目录归属不符'
  entries=("$JOB"/*)
  if [ "${#entries[@]}" -ne 0 ]; then
    for entry in "${entries[@]}"; do printf '工作台已有内容：%q\n' "${entry##*/}" >&2; done
    fail '远程工作台已有任务或未知文件，请先核实上一任务。'
  fi
  # 空挂载点无法 rmdir。重新在部署目录下创建，避免 mv 跨挂载点退化为复制。
  rmdir -- "$JOB" || fail '空工作台不能安全复用，可能是独立挂载点'
fi
old_exists=0; old_size=0; old_hash=''; old_mode=644
if [ -f "$JAR" ]; then old_exists=1; old_size="$(stat -c%s -- "$JAR")"; old_hash="$(hash_file "$JAR")"; old_mode="$(stat -c%a -- "$JAR")"; fi
check="$DIR"
check_space
if [ "$BACKUP_ENABLED" = 1 ] && [ "$old_exists" = 1 ]; then
  mkdir -p -- "$(dirname -- "$BACKUP")"
  check_space
fi
umask 077
mkdir -m 700 -- "$JOB"
claimed=1
( set -C
  printf '%s\n%s\n' "$OWNER" "$TASK_INFO" > "$JOB/task"
  : > "$JOB/journal"
  : > "$JOB/output.log"
  printf 'PREPARED' > "$JOB/state"
)
printf 'old_exists=%s\nold_size=%s\nold_hash=%s\nold_mode=%s\nalgorithm=%s\n' "$old_exists" "$old_size" "$old_hash" "$old_mode" "$algorithm" > "$JOB/preflight"
printf '远端预检通过\n'
