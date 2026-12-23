variable "do_token" {
  description = "DigitalOcean access token"
  type        = string
  sensitive   = true
}

variable "enabled" {
  description = "Whether to create the capacity-manager app"
  type        = bool
  default     = true
}

variable "deployment_domain" {
  description = "Base domain used to identify this deployment"
  type        = string
}

variable "region" {
  description = "Region to deploy to"
  type        = string
}

variable "vpc_id" {
  description = "DigitalOcean VPC used to reach internal CouchDB services"
  type        = string
}

variable "env_b64" {
  description = "Base64 encoded non-secret environment payload"
  type        = string
}

variable "secret_env_b64" {
  description = "Base64 encoded secret environment payload"
  type        = string
  sensitive   = true
}

variable "worker_app_id" {
  description = "DigitalOcean app ID hosting the spatial worker component"
  type        = string
  default     = ""
}

variable "app_name" {
  description = "DigitalOcean app name used to resolve the app ID at runtime"
  type        = string
  default     = ""
  validation {
    condition     = trimspace(var.app_name) == "" || (length(var.app_name) >= 2 && length(var.app_name) <= 32 && can(regex("^[a-z0-9-]+$", var.app_name)))
    error_message = "app_name must be 2-32 characters and contain only lowercase letters, numbers, and hyphens."
  }
}

variable "worker_name" {
  description = "DigitalOcean worker component name to scale"
  type        = string
  default     = "spatial-worker"
}

variable "worker_app_name" {
  description = "DigitalOcean app name dynamically created for the spatial worker"
  type        = string
  validation {
    condition     = length(var.worker_app_name) >= 2 && length(var.worker_app_name) <= 32 && can(regex("^[a-z0-9-]+$", var.worker_app_name))
    error_message = "worker_app_name must be 2-32 characters and contain only lowercase letters, numbers, and hyphens."
  }
}

variable "do_api_token" {
  description = "DigitalOcean API token used by capacity-manager to scale worker app"
  type        = string
  sensitive   = true
  default     = ""
}

variable "do_api_base_url" {
  description = "Optional DigitalOcean API base URL override"
  type        = string
  default     = null
}

variable "do_retry_max_attempts" {
  description = "Optional max retry attempts for DO scale operations"
  type        = number
  default     = null
}

variable "do_retry_base_delay_ms" {
  description = "Optional base retry delay (ms) for DO scale operations"
  type        = number
  default     = null
}

variable "instance_size" {
  description = "DigitalOcean App Platform instance size slug for capacity manager"
  type        = string
  default     = "basic-xxs"
}

variable "worker_instance_size" {
  description = "DigitalOcean App Platform instance size slug for spatial worker"
  type        = string
  default     = "basic-s"
}

variable "worker_delete_idle_ms" {
  description = "Queue-idle buffer before deleting the dynamically created spatial-worker app"
  type        = number
  default     = 300000
  validation {
    condition     = var.worker_delete_idle_ms >= 0
    error_message = "worker_delete_idle_ms must be non-negative."
  }
}

variable "registry_credentials" {
  description = "Container registry credentials for pulling private images"
  type        = any
  sensitive   = true
  default     = null
}

variable "conductor_registry_type" {
  description = "DigitalOcean App Platform registry type"
  type        = string
}

variable "conductor_registry" {
  description = "Container registry or GitHub organization"
  type        = string
}

variable "conductor_repository" {
  description = "Container image repository"
  type        = string
}

variable "conductor_docker_image_tag" {
  description = "Tag of the Conductor API Docker image to deploy"
  type        = string
}
