{{/* Labels of a component: (dict "root" $ "name" "<component>"). */}}
{{- define "dcs.labels" -}}
{{ include "dcs.selector" . }}
app.kubernetes.io/part-of: dcs-onlyoffice
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .root.Chart.Name .root.Chart.Version }}
{{- end }}

{{- define "dcs.selector" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
{{- end }}

{{/* Selects every pod of the release. */}}
{{- define "dcs.releaseSelector" -}}
app.kubernetes.io/part-of: dcs-onlyoffice
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "dcs.domain" -}}
{{- required "domain is required: the public domain of portail.<domain>, docs.<domain> and tdf.<domain>" .Values.domain -}}
{{- end }}

{{- define "dcs.issuer" -}}
{{- required "oidc.issuer is required: the issuer as the provider's discovery document spells it" .Values.oidc.issuer -}}
{{- end }}

{{- define "dcs.kasUri" -}}
https://tdf.{{ include "dcs.domain" . }}/kas
{{- end }}

{{/* An image of the stack: (dict "root" $ "name" "<component>"). */}}
{{- define "dcs.image" -}}
{{- $images := .root.Values.images -}}
{{- printf "%s/%s:%s" $images.registry .name (required "images.tag is required: sha-<the first 7 characters of a commit of main>" $images.tag) -}}
{{- end }}

{{/* An environment variable from the stack's Secret: (dict "root" $ "env" "<NAME>" "key" "<KEY>" "optional" <bool>), key defaulting to the name. */}}
{{- define "dcs.secretEnv" -}}
- name: {{ .env }}
  valueFrom:
    secretKeyRef:
      name: {{ required "existingSecret is required: the Secret of the stack's secrets" .root.Values.existingSecret }}
      key: {{ .key | default .env }}
      {{- if .optional }}
      optional: true
      {{- end }}
{{- end }}

{{/* The label authority's token and its two keys, for the policy service and the init container that readies it (ADR 0012, ADR 0013): SoftHSM's unless another module is named. */}}
{{- define "dcs.labelAuthorityTokenEnv" -}}
{{- $token := .Values.policy.labelAuthorityToken -}}
- name: PKCS11_MODULE
  value: {{ $token.module | default "/usr/lib/softhsm/libsofthsm2.so" | quote }}
- name: PKCS11_TOKEN_LABEL
  value: {{ $token.label | quote }}
- name: BINDING_SIGNING_KEY_LABEL
  value: {{ $token.keyLabel | quote }}
- name: BOUND_LABEL_SIGNING_KEY_LABEL
  value: {{ $token.boundLabelKeyLabel | quote }}
{{ include "dcs.secretEnv" (dict "root" . "env" "PKCS11_PIN") }}
{{- end }}

{{/* The portal's token and its keys, for the portal and the init container that readies it: SoftHSM's unless another module is named. */}}
{{- define "dcs.portalTokenEnv" -}}
{{- $token := .Values.portal.token -}}
- name: PKCS11_MODULE
  value: {{ $token.module | default "/usr/lib/softhsm/libsofthsm2.so" | quote }}
- name: PKCS11_TOKEN_LABEL
  value: {{ $token.label | quote }}
- name: CLIENT_ASSERTION_KEY_LABEL
  value: {{ $token.keyLabel | quote }}
- name: CLIENT_ASSERTION_PUBLISHED_KEY_LABELS
  value: {{ $token.publishedKeyLabels | quote }}
- name: TOKEN_DECRYPTION_KEY_LABEL
  value: {{ $token.decryptionKeyLabel | quote }}
- name: TOKEN_DECRYPTION_PREVIOUS_KEY_LABELS
  value: {{ $token.previousDecryptionKeyLabels | quote }}
{{ include "dcs.secretEnv" (dict "root" . "env" "PKCS11_PIN" "key" "PORTAL_PKCS11_PIN") }}
{{- end }}

{{/* Node selection and pull secrets of a pod, on the nodes of scheduling.nodeSelector. */}}
{{- define "dcs.podScheduling" -}}
{{- include "dcs.podSchedulingOn" (dict "root" . "nodeSelector" .Values.scheduling.nodeSelector) }}
{{- end }}

{{/* The same on other nodes: (dict "root" $ "nodeSelector" <the pod's node selector>). */}}
{{- define "dcs.podSchedulingOn" -}}
{{- with .nodeSelector }}
nodeSelector:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.scheduling.tolerations }}
tolerations:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.scheduling.affinity }}
affinity:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- with .root.Values.images.pullSecrets }}
imagePullSecrets:
  {{- toYaml . | nindent 2 }}
{{- end }}
{{- end }}

{{/*
Waits until the database accepts connections through its Service, which only
happens once the database setup has run (templates/postgres.yaml). It runs as
the user of its pod: given no role, pg_isready would look that user up in the
image, and make no attempt when the image has no account for it.
*/}}
{{- define "dcs.waitForDatabase" -}}
- name: wait-for-database
  image: {{ .Values.postgres.image }}
  imagePullPolicy: IfNotPresent
  command: ["sh", "-c", "until pg_isready -q -t 3 -h postgres -p 5432 -U opentdf -d opentdf; do sleep 2; done"]
  resources:
    requests: {cpu: 10m, memory: 16Mi}
    limits: {memory: 64Mi}
{{- end }}
