variable "do_token" {
  description = "DigitalOcean access token"
  type        = string
  sensitive   = true
}

variable "enabled" {
  description = "Whether to create the spatial-worker app"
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

variable "env_b64" {
  description = "Base64 encoded non-secret environment payload"
  type        = string
}

variable "secret_env_b64" {
  description = "Base64 encoded secret environment payload"
  type        = string
  sensitive   = true
}

variable "worker_name" {
  description = "DigitalOcean worker component name"
  type        = string
  default     = "spatial-worker"
}

variable "instance_size" {
  description = "DigitalOcean App Platform instance size slug for spatial worker"
  type        = string
  default     = "basic-s"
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
