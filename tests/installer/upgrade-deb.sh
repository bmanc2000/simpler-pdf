#!/usr/bin/env bash
# Installs the previous release's .deb, then the new one over it, and checks the
# package was upgraded in place (one package, the new version). Then removes it.
#
#   tests/installer/upgrade-deb.sh old.deb new.deb 1.1.0
set -euo pipefail
old=$1 new=$2 version=$3

sudo apt-get install -y "./$old"
old_version=$(dpkg-query -W -f='${Version}' simpler-pdf)
echo "installed $old_version"
[ "$old_version" != "$version" ] || { echo "FAILED: the old package is already $version"; exit 1; }

sudo apt-get install -y "./$new"
now=$(dpkg-query -W -f='${Version}' simpler-pdf)
[ "$now" = "$version" ] || { echo "FAILED: expected $version after the upgrade, found $now"; exit 1; }
[ "$(dpkg -l | grep -c ' simpler-pdf ')" = 1 ] || { echo "FAILED: more than one simpler-pdf package"; exit 1; }
[ -x /usr/bin/simpler-pdf ] || { echo "FAILED: /usr/bin/simpler-pdf is missing"; exit 1; }
echo "ok: upgraded $old_version -> $now in place"

sudo apt-get remove -y simpler-pdf
! dpkg-query -W -f='${Status}' simpler-pdf 2>/dev/null | grep -q "install ok installed" || { echo "FAILED: still installed after removal"; exit 1; }
echo "Upgrade from $old_version to $version: all checks passed."
