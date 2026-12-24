#!/usr/bin/env bash
# The servers the integration tests need (B63), in Docker and on 127.0.0.1 only: two Dovecots (IMAP) and Mailpit (SMTP;
# it keeps what it receives and passes nothing on).
#
#   servers.sh up     make the certificate and the passwords, start the servers and wait until they answer
#   servers.sh logs   print each server's log and each IMAP session as the first and second Dovecot saw it
#   servers.sh down   remove the servers and the folder below
#
# The certificate, the passwords and servers.json (which the tests read) are in IMAP_TEST_SERVERS, by default
# imap-mcp-servers in the temporary folder (TMPDIR, TMP, TEMP, then /tmp; servers.ts looks in the same order). They are
# made anew by each `up` and are good for nothing else.
set -euo pipefail

# Pinned by digest, each the project's own image.
DOVECOT=dovecot/dovecot@sha256:723e3392fe16c6fad8ddc605ea767cc01b4bad9cd9f13eb1dbac15e79c89b2d4 # 2.4.4
MAILPIT=axllent/mailpit@sha256:1c0beb8db617aa61841cfcbb166529a6c246f606059038e3b0bf08d609fbfb3d # v1.34.1

FULL=imap-mcp-dovecot-full
BASIC=imap-mcp-dovecot-basic
SMTP=imap-mcp-mailpit
WAIT_SECONDS=60

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
temporary=${TMPDIR:-${TMP:-${TEMP:-/tmp}}}
dir=${IMAP_TEST_SERVERS:-${temporary%/}/imap-mcp-servers}
# A file `up` puts in the folder. Nothing is removed from a folder without it: IMAP_TEST_SERVERS could name any folder.
marker=$dir/made-by-servers.sh

# A new password; hidden from the job's log should anything ever print it.
new_password() {
	local password
	password=$(openssl rand -hex 16)
	if [[ -n ${GITHUB_ACTIONS:-} ]]; then echo "::add-mask::$password" >&2; fi
	echo "$password"
}

# start_dovecot <name> <full|basic> <TLS port> <STARTTLS port>
start_dovecot() {
	docker run -d --name "$1" \
		-p "127.0.0.1:$3:31993" -p "127.0.0.1:$4:31143" \
		-v "$here/dovecot/dovecot.conf:/etc/dovecot/dovecot.conf:ro" \
		-v "$here/dovecot/$2.conf:/etc/dovecot/server.conf:ro" \
		-v "$dir/imap-users:/etc/dovecot/users:ro" \
		-v "$dir/tls:/etc/dovecot/ssl:ro" \
		"$DOVECOT" >/dev/null
}

# The first line a server sends on a port, or nothing. In a subshell, so the connection is closed after it.
greeting() (
	exec 3<>"/dev/tcp/127.0.0.1/$1" && read -r -t 2 line <&3 && echo "$line"
) 2>/dev/null

# wait_for <name> <port> <how its greeting starts>
wait_for() {
	local deadline=$((SECONDS + WAIT_SECONDS))
	while ((SECONDS < deadline)); do
		if [[ $(docker inspect -f '{{.State.Running}}' "$1") != true ]]; then
			echo "$1 stopped: see servers.sh logs" >&2
			return 1
		fi
		if [[ $(greeting "$2") == "$3"* ]]; then return 0; fi
		sleep 0.5
	done
	echo "$1 did not answer on port $2 within $WAIT_SECONDS seconds: see servers.sh logs" >&2
	return 1
}

up() {
	# Fails if the folder is there: run `down` first.
	mkdir -m 700 "$dir"
	: >"$marker"
	mkdir -m 755 "$dir/tls"
	# Self-signed, and only for the name localhost. The servers' users in the containers read the files below.
	openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost \
		-keyout "$dir/tls/tls.key" -out "$dir/tls/tls.crt" 2>/dev/null
	local alice_imap alice_smtp bob_imap bob_smtp
	alice_imap=$(new_password)
	alice_smtp=$(new_password)
	bob_imap=$(new_password)
	bob_smtp=$(new_password)
	printf '%s:{PLAIN}%s\n' alice "$alice_imap" bob "$bob_imap" >"$dir/imap-users"
	printf '%s:%s\n' alice "$alice_smtp" bob "$bob_smtp" >"$dir/smtp-users"
	chmod 644 "$dir/tls/tls.key" "$dir/imap-users" "$dir/smtp-users"
	cat >"$dir/servers.json" <<-JSON
		{
			"full": { "tls": 10993, "starttls": 10143 },
			"basic": { "tls": 11993, "starttls": 11143 },
			"smtp": 10025,
			"mailpit": 18025,
			"passwords": {
				"alice": { "imap": "$alice_imap", "smtp": "$alice_smtp" },
				"bob": { "imap": "$bob_imap", "smtp": "$bob_smtp" }
			}
		}
	JSON

	start_dovecot "$FULL" full 10993 10143
	start_dovecot "$BASIC" basic 11993 11143
	docker run -d --name "$SMTP" -p 127.0.0.1:10025:1025 -p 127.0.0.1:18025:8025 \
		-v "$dir/smtp-users:/smtp-users:ro" -v "$dir/tls:/tls:ro" "$MAILPIT" \
		--smtp-auth-file /smtp-users --smtp-tls-cert /tls/tls.crt --smtp-tls-key /tls/tls.key \
		--smtp-require-starttls --smtp-disable-rdns --disable-version-check >/dev/null
	wait_for "$FULL" 10143 "* OK"
	wait_for "$BASIC" 11143 "* OK"
	wait_for "$SMTP" 10025 "220 "
	curl -fsS -o /dev/null --retry 20 --retry-delay 1 --retry-all-errors --max-time 5 \
		--retry-max-time "$WAIT_SECONDS" http://127.0.0.1:18025/readyz
}

logs() {
	local name file sessions
	for name in "$FULL" "$BASIC" "$SMTP"; do
		echo "=== $name"
		docker logs "$name" 2>&1 || true
	done
	[[ -f $marker ]] || return 0
	for name in "$FULL" "$BASIC"; do
		sessions="$dir/sessions-$name"
		rm -rf "$sessions"
		# Dovecot writes <time>-<process>-<n>.in and .out for each session.
		docker cp -q "$name:/tmp" "$sessions" || continue
		for file in "$sessions"/*.in; do
			[[ -f $file ]] || continue
			echo "=== $name session $(basename "$file" .in): received"
			head -c 6000 "$file"
			echo "--- sent"
			head -c 6000 "${file%.in}.out" || true
		done
	done
}

down() {
	docker rm -f -v "$FULL" "$BASIC" "$SMTP" >/dev/null 2>&1 || true
	[[ -d $dir ]] || return 0
	if [[ ! -f $marker ]]; then
		echo "$dir was not made by servers.sh up: nothing in it was removed" >&2
		return 1
	fi
	# Only what up and logs made, by name; anything else there makes rmdir fail.
	rm -rf "$dir/tls" "$dir/sessions-$FULL" "$dir/sessions-$BASIC"
	rm -f "$dir/imap-users" "$dir/smtp-users" "$dir/servers.json" "$marker"
	rmdir "$dir"
}

case ${1:-} in
up | logs | down) "$1" ;;
*)
	echo "usage: servers.sh up | logs | down" >&2
	exit 2
	;;
esac
