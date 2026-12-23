variable "enabled" {
  description = "Whether to create the couch-auth-proxy app"
  type        = bool
  default     = false
}

variable "app_name" {
  description = "DigitalOcean App Platform app name"
  type        = string
  validation {
    condition     = length(var.app_name) >= 2 && length(var.app_name) <= 32 && can(regex("^[a-z0-9-]+$", var.app_name))
    error_message = "app_name must be 2-32 characters and contain only lowercase letters, numbers, and hyphens."
  }
}

variable "region" {
  description = "Region to deploy to"
  type        = string
}

variable "deployment_domain" {
  description = "DigitalOcean DNS zone containing the public CouchDB hostname"
  type        = string
}

variable "couch_domain" {
  description = "Public CouchDB hostname owned by couch-auth-proxy"
  type        = string
}

variable "vpc_id" {
  description = "DigitalOcean VPC used to reach internal CouchDB services"
  type        = string
}

variable "instance_size" {
  description = "DigitalOcean App Platform instance size slug"
  type        = string
  default     = "basic-s"
  validation {
    condition     = trimspace(var.instance_size) != ""
    error_message = "instance_size must be non-empty."
  }
}

variable "instance_count" {
  description = "Number of couch-auth-proxy instances to run"
  type        = number
  default     = 2
  validation {
    condition     = var.instance_count > 0
    error_message = "instance_count must be greater than zero."
  }
}

variable "image_registry_type" {
  description = "DigitalOcean App Platform registry type"
  type        = string
  default     = "GHCR"
  validation {
    condition     = contains(["GHCR", "DOCR", "DOCKER_HUB"], var.image_registry_type)
    error_message = "image_registry_type must be GHCR, DOCR, or DOCKER_HUB."
  }
}

variable "image_registry" {
  description = "Container registry or GitHub organization"
  type        = string
  default     = "peterbaker0"
}

variable "image_repository" {
  description = "Container image repository"
  type        = string
  default     = "couch-auth-proxy"
  validation {
    condition     = trimspace(var.image_repository) != ""
    error_message = "image_repository must be non-empty."
  }
}

variable "image_tag" {
  description = "Pinned image tag for couch-auth-proxy"
  type        = string
  default     = "2.1.0"
  validation {
    condition     = trimspace(var.image_tag) != ""
    error_message = "image_tag must be non-empty."
  }
}

variable "registry_credentials" {
  description = "Container registry credentials for pulling private images"
  type        = any
  sensitive   = true
  default     = null
}

variable "couch_url" {
  description = "Base URL that couch-auth-proxy uses upstream for CouchDB"
  type        = string
  validation {
    condition     = startswith(var.couch_url, "http://") || startswith(var.couch_url, "https://")
    error_message = "couch_url must start with http:// or https://."
  }
}

variable "couch_admin_user" {
  description = "CouchDB admin user"
  type        = string
  sensitive   = true
  validation {
    condition     = trimspace(var.couch_admin_user) != ""
    error_message = "couch_admin_user must be non-empty."
  }
}

variable "couch_admin_password" {
  description = "CouchDB admin password"
  type        = string
  sensitive   = true
  validation {
    condition     = trimspace(var.couch_admin_password) != ""
    error_message = "couch_admin_password must be non-empty."
  }
}

variable "cors_origins" {
  description = "Allowed CORS origins (comma-separated inside proxy env)"
  type        = list(string)
  default     = []
}
