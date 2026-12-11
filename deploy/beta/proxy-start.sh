#!/bin/sh
set -eu

valid_https_origin() {
    case "$1" in
        https://*) authority=${1#https://} ;;
        *) return 1 ;;
    esac
    case "$authority" in
        ''|*[!a-z0-9.:-]*) return 1 ;;
    esac

    printf '%s\n' "$authority" | LC_ALL=C awk '
        BEGIN { FS = ":" }
        NF > 2 || length($1) > 253 { exit 1 }
        NF == 2 && ($2 !~ /^[1-9][0-9]*$/ || $2 + 0 > 65535 || $2 == 443) { exit 1 }
        {
            count = split($1, labels, /[.]/)
            if (count < 2) exit 1
            for (i = 1; i <= count; i++) {
                if (length(labels[i]) > 63 || labels[i] !~ /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) exit 1
            }
            if ($1 ~ /^[0-9.]+$/) {
                if (count != 4) exit 1
                for (i = 1; i <= count; i++) {
                    if (labels[i] !~ /^(0|[1-9][0-9]*)$/ || labels[i] + 0 > 255) exit 1
                }
            } else if (labels[count] ~ /^[0-9]+$/) {
                exit 1
            }
        }
    '
}

if ! valid_https_origin "${APP_ORIGIN:-}"; then
    echo 'APP_ORIGIN must be a canonical https:// origin for a lowercase DNS name or an IPv4 address.' >&2
    exit 1
fi
if ! valid_https_origin "${WEBHOOK_NTFY_PRIVATE_ORIGIN:-}"; then
    echo 'WEBHOOK_NTFY_PRIVATE_ORIGIN must be a canonical https:// origin for a lowercase DNS name or an IPv4 address.' >&2
    exit 1
fi
if [ "$APP_ORIGIN" = "$WEBHOOK_NTFY_PRIVATE_ORIGIN" ]; then
    echo 'The inspector and ntfy must use distinct origins.' >&2
    exit 1
fi

inspector_authority=${APP_ORIGIN#https://}
export BETA_TLS_DEFAULT_NAME=${inspector_authority%%:*}
exec "$@"
