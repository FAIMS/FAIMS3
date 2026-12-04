variable "enabled" {
  description = "Whether the legacy standalone spatial-worker app should exist"
  type        = bool
  default     = true
}

variable "do_token" {
  description = "DigitalOcean access token"
  type        = string
  sensitive   = true
}

variable "deployment_domain" {
  description = "Base domain used to identify this deployment"
  type        = string
  default     = ""
}

variable "region" {
  description = "Region to deploy to"
  type        = string
  default     = "syd1"
}

variable "env_b64" {
  description = "Base64 encoded non-secret environment payload"
  type        = string
  default     = ""
}

variable "secret_env_b64" {
  description = "Base64 encoded secret environment payload"
  type        = string
  sensitive   = true
  default     = ""
}

variable "worker_name" {
  description = "DigitalOcean worker component name"
  type        = string
  default     = "spatial-worker"
}

variable "instance_size" {
  description = "DigitalOcean App Platform instance size slug"
  type        = string
  default     = "basic-s"
}

variable "registry_credentials" {
  description = "Container registry credentials"
  type        = any
  sensitive   = true
  default     = null
}

variable "conductor_registry_type" {
  description = "Container registry type"
  type        = string
  default     = "GHCR"
}

variable "conductor_registry" {
  description = "Container registry or organization"
  type        = string
  default     = "faims"
}

variable "conductor_repository" {
  description = "Container image repository"
  type        = string
  default     = "faims3-api"
}

variable "conductor_docker_image_tag" {
  description = "Conductor image tag"
  type        = string
  default     = "replace-with-pinned-tag"
}
