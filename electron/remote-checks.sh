algorithm=none
if command -v sha256sum >/dev/null; then algorithm=sha256sum; elif command -v shasum >/dev/null; then algorithm=shasum; elif command -v openssl >/dev/null; then algorithm=openssl; fi
hash_file() { case "$algorithm" in sha256sum) sha256sum -- "$1" | awk '{print $1}';; shasum) shasum -a 256 -- "$1" | awk '{print $1}';; openssl) openssl dgst -sha256 "$1" | awk '{print $NF}';; none) printf '';; esac; }
if [ "$algorithm" = none ]; then [ "$ALLOW_WEAK" = 1 ] && [ "$MODE" = jar ] || fail '远端缺少 SHA-256 工具（sha256sum/shasum/openssl），Docker 必须保证容器内哈希校验'; fi
# 试运行只检查最近的已有父目录，正式预检在持锁后按实际目录重新核算。
check_destination() {
  [ "$(readlink -m -- "$DIR")" = "$DIR" ] && [ ! -L "$DIR" ] || fail '部署目录包含符号链接，或实际路径与配置不一致'
  check="$DIR"
  if [ ! -d "$DIR" ]; then
    [ "$CREATE_DIR" = 1 ] || fail '部署目录不存在，未允许创建'
    while [ ! -e "$check" ]; do check="$(dirname -- "$check")"; done
  fi
  [ -d "$check" ] && [ -w "$check" ] && [ -x "$check" ] || fail '部署目录或父目录不可写'
  [ ! -L "$JAR" ] || fail '目标 JAR 是符号链接，请配置实际文件路径'
  if [ -e "$JAR" ]; then [ -f "$JAR" ] && [ -r "$JAR" ] || fail '旧 JAR 不是可读普通文件'; fi
}
check_space() {
  required=$(( (NEW_SIZE * 2 + old_size + 10485760 + 1023) / 1024 ))
  available="$(df -Pk -- "$check" | awk 'END {print $4}')"
  [[ "$available" =~ ^[0-9]+$ ]] && [ "$available" -ge "$required" ] || fail '部署分区可用空间不足'
  if [ "$BACKUP_ENABLED" = 1 ] && [ "$old_exists" = 1 ]; then
    [ ! -e "$BACKUP" ] && [ ! -L "$BACKUP" ] || fail "备份名称已存在，拒绝覆盖：$BACKUP"
    parent="$(dirname -- "$BACKUP")"
    while [ ! -e "$parent" ]; do
      [ ! -L "$parent" ] || fail '备份目录链接无效'
      parent="$(dirname -- "$parent")"
    done
    [ -d "$parent" ] && [ -w "$parent" ] && [ -x "$parent" ] || fail '备份目录不可写'
    available="$(df -Pk -- "$parent" | awk 'END {print $4}')"; required=$(( (old_size + 10485760 + 1023) / 1024 ))
    [[ "$available" =~ ^[0-9]+$ ]] && [ "$available" -ge "$required" ] || fail '备份分区可用空间不足'
  fi
}
