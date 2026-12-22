#!/bin/sh
# Creates deploy/.env from deploy/.env.example with freshly generated secrets.
# On an existing deploy/.env, sets the secrets that are missing or empty, such
# as those an upgrade introduces, and changes nothing else: other new settings
# have defaults in the Compose file. A deploy/.env that trusts no certificate
# authority gets a demo one, which certifies the key the label authority's
# token generates, and the demo authority's revocation list, which revokes
# nothing and stays fresh ten years, as long as the authority: the policy
# service verifies no signature whose certificate status no fresh list gives.
# A deploy/.env whose demo authority has no list gets one. The signing key
# that earlier versions kept in deploy/.env
# goes, since the token generates and keeps the key (ADR 0012): the
# certificate of the key that goes joins the previous signing certificates,
# which still check what it signed. A deploy/.env that trusts no authority of
# mission profiles, of either role, gets a demo mission authority and a demo
# endorsing authority, with their lists (ADR 0018); one whose demo
# authorities of missions have no lists gets them.
set -eu
umask 077

DEPLOY_DIR=$(cd "$(dirname "$0")/.." && pwd)
ENV_FILE="$DEPLOY_DIR/.env"
EXAMPLE="$DEPLOY_DIR/.env.example"

SECRETS="ONLYOFFICE_JWT_SECRET OIDC_CLIENT_SECRET OPENTDF_DB_PASSWORD OPENTDF_PLATFORM_DB_PASSWORD DIRECTORY_DB_PASSWORD DIRECTORY_READER_PASSWORD JOURNAL_DB_PASSWORD OPENTDF_PROVISIONER_CLIENT_SECRET DIRECTORY_ADMINISTRATION_SECRET OPENTDF_KAS_ROOT_KEY BINDING_SIGNATURE_SECRET POLICY_CLIENT_SECRET PKCS11_PIN PKCS11_SO_PIN PORTAL_PKCS11_PIN PORTAL_PKCS11_SO_PIN TESTS_CLIENT_SECRET"
# The settings of the demo authority that certifies the label authority's
# key, when deploy/.env trusts no authority.
AUTHORITY_SETTINGS="BINDING_TRUST_ANCHORS BINDING_AUTHORITY_KEY"
# Those of the demo authorities of mission profiles' two roles, when
# deploy/.env trusts no authority of either: no service reads their keys,
# with which the tests and the demo certify the signers of their profiles.
MISSION_AUTHORITY_SETTINGS="MISSION_AUTHORITY_TRUST_ANCHORS MISSION_AUTHORITY_KEY ENDORSING_AUTHORITY_TRUST_ANCHORS ENDORSING_AUTHORITY_KEY"

# Where the keys and certificates are generated.
KEY_DIR=$(mktemp -d)
trap 'rm -rf "$KEY_DIR" "$ENV_FILE.new"' EXIT
cat > "$KEY_DIR/extensions.cnf" << 'EXTENSIONS'
[ authority ]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
EXTENSIONS

# OpenSSL reports on each certificate it signs: shown only when it fails.
quietly() {
  if ! output=$("$@" 2>&1); then
    printf '%s\n' "$output" >&2
    return 1
  fi
}

# Whether deploy/.env gives a setting a value.
is_set() {
  grep -q "^$1=." "$ENV_FILE"
}

# A value that deploy/.env sets.
value_of() {
  sed -n "s/^$1=//p" "$ENV_FILE" | head -n 1
}

# A key or certificates that deploy/.env sets in base64, decoded.
decoded() {
  value_of "$1" | openssl base64 -d -A
}

# A generated key or certificate, base64-encoded to fit on one line.
encoded() {
  openssl base64 -A < "$KEY_DIR/$1"
}

# A new demo certificate authority, ECDSA P-256, as $KEY_DIR/$1.key and
# $1.pem, named $2, generated before deploy/.env is written, so that a
# failure leaves it unchanged.
new_role_authority() {
  openssl ecparam -name prime256v1 -genkey -noout -out "$KEY_DIR/$1.key"
  openssl req -new -key "$KEY_DIR/$1.key" -subj "/CN=$2" -out "$KEY_DIR/$1.csr"
  quietly openssl x509 -req -in "$KEY_DIR/$1.csr" -signkey "$KEY_DIR/$1.key" -days 3650 -sha256 \
    -extfile "$KEY_DIR/extensions.cnf" -extensions authority -out "$KEY_DIR/$1.pem"
}

# The revocation list of the authority $KEY_DIR/$1, which revokes nothing,
# fresh ten years, as $KEY_DIR/$1.crl, generated before deploy/.env is
# written.
new_role_list() {
  mkdir "$KEY_DIR/$1-ca"
  : > "$KEY_DIR/$1-ca/index.txt"
  printf '01\n' > "$KEY_DIR/$1-ca/crlnumber"
  printf '[ ca ]\ndefault_ca = demo\n[ demo ]\ndatabase = index.txt\ncrlnumber = crlnumber\ndefault_md = sha256\n' > "$KEY_DIR/$1-ca/ca.cnf"
  (cd "$KEY_DIR/$1-ca" && quietly openssl ca -config ca.cnf -gencrl -keyfile "../$1.key" -cert "../$1.pem" -crldays 3650 -out "../$1.crl")
}

# The demo authority that certifies the label authority's keys, and its list.
new_authority() {
  new_role_authority authority "DCS ONLYOFFICE demo signing authority"
}

new_revocation_list() {
  new_role_list authority
}

new_mission_authorities() {
  new_role_authority mission-authority "DCS ONLYOFFICE demo mission authority"
  new_role_authority endorsing-authority "DCS ONLYOFFICE demo endorsing authority"
}

# The lists of both demo authorities of missions, one after the other.
new_mission_lists() {
  new_role_list mission-authority
  new_role_list endorsing-authority
  cat "$KEY_DIR/mission-authority.crl" "$KEY_DIR/endorsing-authority.crl" > "$KEY_DIR/mission-lists.crl"
}

# A line of .env.example, with a fresh value when it is an empty secret.
with_secret() {
  case "$1" in
    OPENTDF_DB_PASSWORD=)
      printf '%s%s\n' "$1" "$(openssl rand -hex 24)" ;;
    ONLYOFFICE_JWT_SECRET= | OIDC_CLIENT_SECRET= | OPENTDF_PLATFORM_DB_PASSWORD= | DIRECTORY_DB_PASSWORD= | \
      DIRECTORY_READER_PASSWORD= | JOURNAL_DB_PASSWORD= | OPENTDF_PROVISIONER_CLIENT_SECRET= | DIRECTORY_ADMINISTRATION_SECRET= | \
      OPENTDF_KAS_ROOT_KEY= | BINDING_SIGNATURE_SECRET= | POLICY_CLIENT_SECRET= | PKCS11_PIN= | PKCS11_SO_PIN= | \
      PORTAL_PKCS11_PIN= | PORTAL_PKCS11_SO_PIN= | TESTS_CLIENT_SECRET=)
      printf '%s%s\n' "$1" "$(openssl rand -hex 32)" ;;
    BINDING_TRUST_ANCHORS=)
      printf '%s%s\n' "$1" "$(encoded authority.pem)" ;;
    BINDING_AUTHORITY_KEY=)
      printf '%s%s\n' "$1" "$(encoded authority.key)" ;;
    BINDING_REVOCATION_LISTS=)
      printf '%s%s\n' "$1" "$(encoded authority.crl)" ;;
    MISSION_AUTHORITY_TRUST_ANCHORS=)
      printf '%s%s\n' "$1" "$(encoded mission-authority.pem)" ;;
    MISSION_AUTHORITY_KEY=)
      printf '%s%s\n' "$1" "$(encoded mission-authority.key)" ;;
    ENDORSING_AUTHORITY_TRUST_ANCHORS=)
      printf '%s%s\n' "$1" "$(encoded endorsing-authority.pem)" ;;
    ENDORSING_AUTHORITY_KEY=)
      printf '%s%s\n' "$1" "$(encoded endorsing-authority.key)" ;;
    MISSION_REVOCATION_LISTS=)
      printf '%s%s\n' "$1" "$(encoded mission-lists.crl)" ;;
    *)
      printf '%s\n' "$1" ;;
  esac
}

# Without OpenSSL, the secrets would be left empty.
require_openssl() {
  if ! command -v openssl > /dev/null 2>&1; then
    echo "OpenSSL generates the secrets of $ENV_FILE: install it, then run this command again" >&2
    exit 1
  fi
}

if [ ! -e "$ENV_FILE" ]; then
  require_openssl
  new_authority
  new_revocation_list
  new_mission_authorities
  new_mission_lists
  while IFS= read -r line || [ -n "$line" ]; do
    with_secret "$line"
  done < "$EXAMPLE" > "$ENV_FILE"
  echo "created $ENV_FILE"
  exit 0
fi

anchors_set=false
is_set BINDING_TRUST_ANCHORS && anchors_set=true
if is_set BINDING_AUTHORITY_KEY && [ "$anchors_set" = false ]; then
  echo "$ENV_FILE sets BINDING_AUTHORITY_KEY without its certificate, the first of BINDING_TRUST_ANCHORS: set it, or empty both" >&2
  exit 1
fi

# Whether deploy/.env signs with the self-signed demo certificate that this
# script generated before demo authorities existed.
signs_with_self_signed_demo_certificate() {
  decoded BINDING_SIGNING_CERTIFICATE > "$KEY_DIR/earlier.pem"
  subject=$(openssl x509 -in "$KEY_DIR/earlier.pem" -noout -subject)
  issuer=$(openssl x509 -in "$KEY_DIR/earlier.pem" -noout -issuer)
  [ "${subject#subject=}" = "${issuer#issuer=}" ] && [ "${subject#*DCS ONLYOFFICE demo binding signer}" != "$subject" ]
}

missing=""
for name in $SECRETS; do
  if ! is_set "$name"; then
    missing="$missing $name"
  fi
done
# Earlier versions kept the label authority's key in deploy/.env, with its
# certificate in BINDING_SIGNING_CERTIFICATE, which now gives the token's
# key the certificate that the deployment's own authority issued.
migrated=false
is_set BINDING_SIGNING_KEY && migrated=true
# Whether deploy/.env gives a certificate that an authority issued: not the
# self-signed demo one of the first versions, which no authority issued. The
# certificate of a key that goes then joins the previous signing
# certificates, which still check what that key signed.
issued_certificate=false
if is_set BINDING_SIGNING_CERTIFICATE; then
  issued_certificate=true
  if [ "$migrated" = true ]; then
    require_openssl
    if signs_with_self_signed_demo_certificate; then
      issued_certificate=false
    fi
  fi
fi
# A demo authority, which certifies the token's key, comes with a deploy/.env
# that trusts none, unless the deployment's own authority issued its
# certificate.
if [ "$anchors_set" = false ] && [ "$issued_certificate" = false ]; then
  missing="$missing $AUTHORITY_SETTINGS"
fi
# The demo authority, new or not, comes with its revocation list when
# deploy/.env gives none.
demo_list=none
if ! is_set BINDING_REVOCATION_LISTS; then
  case " $missing " in
    *" BINDING_AUTHORITY_KEY "*) demo_list=new ;;
    *)
      if is_set BINDING_AUTHORITY_KEY; then
        demo_list=existing
      fi ;;
  esac
fi
if [ "$demo_list" != none ]; then
  missing="$missing BINDING_REVOCATION_LISTS"
fi
# The demo authorities of missions come with a deploy/.env that trusts no
# authority of either role; they, new or not, come with their lists when
# deploy/.env gives none.
mission_lists=none
if ! is_set MISSION_AUTHORITY_TRUST_ANCHORS && ! is_set ENDORSING_AUTHORITY_TRUST_ANCHORS; then
  missing="$missing $MISSION_AUTHORITY_SETTINGS"
  is_set MISSION_REVOCATION_LISTS || mission_lists=new
elif ! is_set MISSION_REVOCATION_LISTS && is_set MISSION_AUTHORITY_KEY && is_set ENDORSING_AUTHORITY_KEY; then
  mission_lists=existing
fi
if [ "$mission_lists" != none ]; then
  missing="$missing MISSION_REVOCATION_LISTS"
fi

# A line of deploy/.env: none for the key that earlier versions kept, and no
# value for its certificate, which joins the previous signing certificates
# when an authority issued it; a fresh value for a missing secret.
filled() {
  case "$migrated:$issued_certificate:$1" in
    true:*:BINDING_SIGNING_KEY=*)
      return ;;
    true:*:BINDING_SIGNING_CERTIFICATE=*)
      printf 'BINDING_SIGNING_CERTIFICATE=\n'
      return ;;
    true:true:BINDING_PREVIOUS_CERTIFICATES=*)
      printf 'BINDING_PREVIOUS_CERTIFICATES=%s\n' "$(encoded previous.pem)"
      return ;;
  esac
  case "$1" in
    *=)
      case " $missing " in
        *" ${1%=} "*)
          with_secret "$1"
          return ;;
      esac ;;
  esac
  printf '%s\n' "$1"
}

if [ -n "$missing" ] || [ "$migrated" = true ]; then
  require_openssl
  case " $missing " in
    *" BINDING_AUTHORITY_KEY "*) new_authority ;;
  esac
  # The demo authority's certificate is the first of the trust anchors.
  if [ "$demo_list" = existing ]; then
    decoded BINDING_AUTHORITY_KEY > "$KEY_DIR/authority.key"
    decoded BINDING_TRUST_ANCHORS | openssl x509 -out "$KEY_DIR/authority.pem"
  fi
  if [ "$demo_list" != none ]; then
    new_revocation_list
  fi
  case " $missing " in
    *" MISSION_AUTHORITY_KEY "*) new_mission_authorities ;;
  esac
  if [ "$mission_lists" = existing ]; then
    decoded MISSION_AUTHORITY_KEY > "$KEY_DIR/mission-authority.key"
    decoded MISSION_AUTHORITY_TRUST_ANCHORS | openssl x509 -out "$KEY_DIR/mission-authority.pem"
    decoded ENDORSING_AUTHORITY_KEY > "$KEY_DIR/endorsing-authority.key"
    decoded ENDORSING_AUTHORITY_TRUST_ANCHORS | openssl x509 -out "$KEY_DIR/endorsing-authority.pem"
  fi
  if [ "$mission_lists" != none ]; then
    new_mission_lists
  fi
  # The previous signing certificates, then the one of the key that goes.
  if [ "$migrated" = true ] && [ "$issued_certificate" = true ]; then
    {
      decoded BINDING_PREVIOUS_CERTIFICATES
      decoded BINDING_SIGNING_CERTIFICATE
    } > "$KEY_DIR/previous.pem"
  fi
  {
    while IFS= read -r line || [ -n "$line" ]; do
      filled "$line"
    done < "$ENV_FILE"
    # Secrets without even an empty line.
    for name in $missing; do
      grep -q "^$name=" "$ENV_FILE" || with_secret "$name="
    done
    # A deploy/.env written before previous signing certificates existed has
    # no line for them.
    if [ "$migrated" = true ] && [ "$issued_certificate" = true ] && ! grep -q "^BINDING_PREVIOUS_CERTIFICATES=" "$ENV_FILE"; then
      printf 'BINDING_PREVIOUS_CERTIFICATES=%s\n' "$(encoded previous.pem)"
    fi
  } > "$ENV_FILE.new"
  mv "$ENV_FILE.new" "$ENV_FILE"
fi
count=0
for name in $missing; do
  echo "set $name"
  count=$((count + 1))
done
echo "$ENV_FILE had $count missing secret(s)"
if [ "$migrated" = true ]; then
  echo "removed BINDING_SIGNING_KEY, the key that earlier versions kept here, and emptied BINDING_SIGNING_CERTIFICATE: the label authority's token generates its keys when the stack starts"
  if [ "$issued_certificate" = true ]; then
    echo "added the certificate of the key removed to BINDING_PREVIOUS_CERTIFICATES: the portions sealed before still open without a warning"
  fi
  if ! is_set BINDING_AUTHORITY_KEY; then
    echo "$ENV_FILE holds no demo authority to certify the token's new keys: the stack starts once you give their certificates. Run docker compose run --rm label-authority-token, which names the public key of each key to certify, have your authority certify them, then set BINDING_SIGNING_CERTIFICATE and BOUND_LABEL_SIGNING_CERTIFICATE to their certificates, base64-encoded"
  fi
fi
