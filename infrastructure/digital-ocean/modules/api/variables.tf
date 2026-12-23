variable "do_token" {
  description = "digital ocean access token"
  type        = string
  sensitive   = true
  validation {
    condition     = trimspace(var.do_token) != "" && !contains(["x", "changeme", "replace-me"], lower(trimspace(var.do_token)))
    error_message = "do_token must be set to a non-placeholder value."
  }
}
variable "app_name" {
  description = "DigitalOcean App Platform application name"
  type        = string
  validation {
    condition     = length(var.app_name) >= 2 && length(var.app_name) <= 32 && can(regex("^[a-z0-9-]+$", var.app_name))
    error_message = "app_name must be 2-32 characters and contain only lowercase letters, numbers, and hyphens."
  }
}
variable "deployment_domain" {
  description = "Base domain used to identify this deployment"
  type        = string
  validation {
    condition     = trimspace(var.deployment_domain) != "" && can(regex("^[a-zA-Z0-9]([a-zA-Z0-9-]*\\.)+[a-zA-Z]{2,}$", var.deployment_domain))
    error_message = "deployment_domain must be a non-empty FQDN-style hostname."
  }
}
variable "api_domain" {
  description = "Full public domain for the API service"
  type        = string
  validation {
    condition     = trimspace(var.api_domain) != "" && can(regex("^[a-zA-Z0-9]([a-zA-Z0-9-]*\\.)+[a-zA-Z]{2,}$", var.api_domain))
    error_message = "api_domain must be a non-empty FQDN-style hostname."
  }
}
variable "couchdb_public_url" {
  description = "Public HTTPS URL of the CouchDB endpoint advertised to clients"
  type        = string
  validation {
    condition     = startswith(var.couchdb_public_url, "https://")
    error_message = "couchdb_public_url must be an HTTPS URL."
  }
}

variable "couchdb_internal_url" {
  description = "Internal HTTPS URL used by backend services to talk directly to CouchDB"
  type        = string
  validation {
    condition     = startswith(var.couchdb_internal_url, "http://") || startswith(var.couchdb_internal_url, "https://")
    error_message = "couchdb_internal_url must be an HTTP(S) URL."
  }
}
variable "couchdb_readiness_token" {
  description = "Completion token from the CouchDB load-balancer readiness gate"
  type        = string
  validation {
    condition     = trimspace(var.couchdb_readiness_token) != ""
    error_message = "couchdb_readiness_token must be supplied after the readiness check completes."
  }
}
variable "contact_email" {
  description = "Contact email address for Let's Encrypt SSL certificate"
  type        = string
  validation {
    condition     = trimspace(var.contact_email) != "" && can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.contact_email))
    error_message = "contact_email must be a valid email address."
  }
}
variable "conductor_docker_image_tag" {
  description = "Tag of the Conductor API Docker image to deploy"
  type        = string
  validation {
    condition     = trimspace(var.conductor_docker_image_tag) != "" && lower(trimspace(var.conductor_docker_image_tag)) != "latest" && !contains(["x", "changeme", "replace-me"], lower(trimspace(var.conductor_docker_image_tag)))
    error_message = "conductor_docker_image_tag must be explicitly pinned and cannot be latest or a placeholder value."
  }
}
variable "conductor_registry_type" {
  description = "DigitalOcean App Platform registry type"
  type        = string
  default     = "GHCR"
  validation {
    condition     = contains(["GHCR", "DOCR", "DOCKER_HUB"], var.conductor_registry_type)
    error_message = "conductor_registry_type must be GHCR, DOCR, or DOCKER_HUB."
  }
}
variable "conductor_registry" {
  description = "Container registry or GitHub organization"
  type        = string
  default     = "faims"
}
variable "conductor_repository" {
  description = "Container image repository"
  type        = string
  default     = "faims3-api"
  validation {
    condition     = trimspace(var.conductor_repository) != ""
    error_message = "conductor_repository must be non-empty."
  }
}
variable "conductor_env_b64" {
  description = "base64 encoded non-secret environment payload for conductor deployment"
  type        = string
}
variable "conductor_secret_env_b64" {
  description = "base64 encoded secret environment payload for conductor deployment"
  type        = string
  sensitive   = true
}
variable "signing_private_key" {
  description = "Base64-encoded PKCS#8 private signing key"
  type        = string
  sensitive   = true
  validation {
    condition     = trimspace(var.signing_private_key) != ""
    error_message = "signing_private_key must be supplied from do-secrets.enc.json."
  }
}
variable "signing_public_key" {
  description = "Base64-encoded SPKI public signing key"
  type        = string
  sensitive   = true
  validation {
    condition     = trimspace(var.signing_public_key) != ""
    error_message = "signing_public_key must be supplied from do-secrets.enc.json."
  }
}
variable "region" {
  description = "Region to deploy to"
  type        = string
  default     = "syd1"
  validation {
    condition     = contains(["syd1", "sfo3", "nyc1", "nyc3", "fra1", "lon1", "ams3", "sgp1", "tor1", "blr1"], var.region)
    error_message = "region must be an approved DigitalOcean region slug."
  }
}

variable "vpc_id" {
  description = "DigitalOcean VPC used to reach internal CouchDB services"
  type        = string
}

variable "instance_size" {
  description = "Size of the instance to provision for conductor"
  type        = string
  default     = "s-1vcpu-1gb"
  validation {
    condition     = trimspace(var.instance_size) != ""
    error_message = "instance_size must be non-empty."
  }
}

variable "ttl_cleanup_enabled" {
  description = "Whether to run a POST_DEPLOY TTL cleanup job in the API app"
  type        = bool
  default     = false
}

variable "ttl_cleanup_instance_size" {
  description = "DigitalOcean App Platform instance size slug for the TTL cleanup job"
  type        = string
  default     = "basic-xxs"
  validation {
    condition     = trimspace(var.ttl_cleanup_instance_size) != ""
    error_message = "ttl_cleanup_instance_size must be non-empty."
  }
}

variable "ttl_cleanup_args" {
  description = "Additional CLI args appended to the fixed ttl cleanup run command"
  type        = list(string)
  default     = []
}

variable "couch_auth_proxy_enabled" {
  description = "Whether couch-auth-proxy is deployed as the public Couch endpoint"
  type        = bool
  default     = false
}

variable "couch_auth_proxy_internal_url" {
  description = "Optional internal URL used by Conductor to warm couch-auth-proxy before ACL patching"
  type        = string
  default     = ""
}

variable "registry_credentials" {
  description = "Github registry credentials for pulling private images"
  type        = any
  sensitive   = true
}
