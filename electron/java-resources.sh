# 只读取进程元数据，不执行服务程序、不附加 JVM，也不返回命令行原文。
export LC_ALL=C
expected="$(readlink -f -- "$TARGET_JAR" 2>/dev/null)" || expected="$TARGET_JAR"
matched=
count=0
for process in /proc/[0-9]*; do
  IFS= read -r name 2>/dev/null < "$process/comm" || continue
  [ "$name" = java ] || continue
  pid="${process##*/}"
  jar="$(tr '\000' '\n' 2>/dev/null < "$process/cmdline" | awk '$0=="-jar" {if (getline) print; exit}')"
  [ -n "$jar" ] && [ "${jar##*/}" = "${TARGET_JAR##*/}" ] || continue
  case "$jar" in
    /*) ;;
    *) cwd="$(readlink -- "$process/cwd" 2>/dev/null)" || {
      printf 'candidate\t%s\n' "$pid"
      count=$((count+1))
      continue
    }
    jar="$cwd/$jar";;
  esac
  actual="$(readlink -f -- "$jar" 2>/dev/null)" || actual="$jar"
  if [ "$actual" = "$expected" ]; then
    printf 'exact\t%s\n' "$pid"
    matched="$pid"
    count=$((count+1))
  fi
done
[ "$count" -eq 1 ] && [ -n "$matched" ] || exit 0
process="/proc/$matched"
start_tick() {
  awk '{sub(/^.*\) /,""); print $20}' "$process/stat" 2>/dev/null
}
started="$(start_tick)"
[ -n "$started" ] || exit 0
facts="$(
  ps -p "$matched" -o etimes=,pcpu=,rss= 2>/dev/null | awk 'NF==3 {print "facts\t"$1"\t"$2"\t"$3}'
  tr '\000' '\n' 2>/dev/null < "$process/cmdline" | awk '
    $0=="-jar" {exit}
    /^-Xmx[0-9]+[kKmMgGtT]?$/ {heap=substr($0,5)}
    /^-XX:MaxHeapSize=[0-9]+[kKmMgGtT]?$/ {heap=substr($0,17)}
    END {if (heap!="") print "heap\t"heap}'
  exe="$(readlink -- "$process/exe" 2>/dev/null)"
  if [ -n "$exe" ]; then
    home="${exe%/bin/java}"
    for release in "$home/release" "$home/../release"; do
      if [ -r "$release" ]; then
        sed -n 's/^JAVA_VERSION="\([^"]*\)"$/version\t\1/p' "$release"
        break
      fi
    done
  fi
  ss -H -lntup 2>/dev/null | awk -v pid="$matched" '$0 ~ ("pid="pid"[,)]") {print "port\t"$1"\t"$5}'
)"
[ "$(start_tick)" = "$started" ] || exit 0
printf 'live\t%s\n%s\n' "$matched" "$facts"
