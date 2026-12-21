#!/usr/bin/env bash
# Shared CLI parsing, AWS region discovery, and .env quoting helpers for
# api-env-from-cdk-stack.sh and app-env-from-cdk-stack.sh.

# Parse `<stack-name> [--region REGION] [-o OUTPUT] [-h|--help]`.
# Callers must define `usage()` and initialise `STACK_NAME`, `OUTPUT_FILE`, and
# `AWS_REGION` before calling.
parse_cdk_env_export_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -h|--help)
        usage 0
        ;;
      -r|--region)
        AWS_REGION="$2"
        shift 2
        ;;
      -o|--output)
        OUTPUT_FILE="$2"
        shift 2
        ;;
      -*)
        echo "Unknown option: $1" >&2
        usage 1
        ;;
      *)
        if [[ -z "$STACK_NAME" ]]; then
          STACK_NAME="$1"
        else
          echo "Unexpected argument: $1" >&2
          usage 1
        fi
        shift
        ;;
    esac
  done

  if [[ -z "$STACK_NAME" ]]; then
    echo "Error: CDK stack name is required." >&2
    echo "" >&2
    usage 1
  fi
}

require_cmd() {
  local cmd="$1"
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: ${cmd} is not installed." >&2
    exit 1
  fi
}

# Populate AWS_REGION from CloudFormation StackId ARN or AWS CLI config if unset.
resolve_stack_region() {
  if [[ -z "$AWS_REGION" ]]; then
    local stack_id
    stack_id="$(aws cloudformation describe-stacks \
      --stack-name "$STACK_NAME" \
      --query 'Stacks[0].StackId' \
      --output text 2>/dev/null || true)"
    if [[ "$stack_id" =~ ^arn:[^:]+:cloudformation:([^:]+): ]]; then
      AWS_REGION="${BASH_REMATCH[1]}"
    else
      AWS_REGION="$(aws configure get region 2>/dev/null || true)"
    fi
    if [[ -z "$AWS_REGION" || "$AWS_REGION" == "None" ]]; then
      echo "Error: could not determine region; set AWS_REGION or pass --region." >&2
      exit 1
    fi
  fi
}

# Escape a value for a double-quoted .env line (see api/.env.dist SAML PEM convention).
escape_env_value() {
  local v="$1"
  v="${v//\\/\\\\}"
  v="${v//$'\n'/\\n}"
  v="${v//$'\r'/}"
  v="${v//\"/\\\"}"
  printf '%s' "$v"
}

# Write a single KEY=VALUE line (must be exactly one line in the output file).
emit_env_line() {
  local key="$1"
  local value="$2"
  local force_quote="${3:-0}"
  local quote=$force_quote

  if [[ "$value" == *$'\n'* || "$value" == *$'\r'* ]]; then
    quote=1
  fi
  [[ "$value" =~ [[:space:]#] ]] && quote=1
  [[ "$value" == *\"* ]] && quote=1
  [[ "$value" == *\'* ]] && quote=1
  [[ "$value" == *'$'* ]] && quote=1
  [[ "$value" == *'`'* ]] && quote=1

  if ((quote)); then
    printf '%s="%s"\n' "$key" "$(escape_env_value "$value")"
  else
    printf '%s=%s\n' "$key" "$value"
  fi
}
