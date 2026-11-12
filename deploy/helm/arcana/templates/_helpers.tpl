{{- define "arcana.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "arcana.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "arcana.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | quote }}
app.kubernetes.io/name: {{ include "arcana.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Values.image.tag | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "arcana.selectorLabels" -}}
app.kubernetes.io/name: {{ include "arcana.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: server
{{- end }}

{{- define "arcana.worker.fullname" -}}
{{- printf "%s-worker" (include "arcana.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "arcana.worker.selectorLabels" -}}
app.kubernetes.io/name: {{ include "arcana.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: worker
{{- end }}

{{- define "arcana.imageCache.fullname" -}}
{{- printf "%s-images" (include "arcana.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "arcana.postgresql.fullname" -}}
{{- printf "%s-postgresql" (include "arcana.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "arcana.postgresql.selectorLabels" -}}
app.kubernetes.io/name: {{ include "arcana.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: postgresql
{{- end }}

{{/* The Secret every container reads its credentials from. */}}
{{- define "arcana.secretName" -}}
{{- default (include "arcana.fullname" .) .Values.secret.existingSecret }}
{{- end }}
