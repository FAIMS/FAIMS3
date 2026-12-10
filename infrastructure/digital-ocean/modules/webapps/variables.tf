variable "do_token" {
  description = "digital ocean access token"
  type        = string
  sensitive   = true
}

variable "region" {
  description = "Region to deploy to"
  type        = string
  default     = "syd1"
}

variable "deployment_domain" {
  description = "Base domain used to identify this deployment"
  type        = string
}

variable "app_name" {
  description = "DigitalOcean App Platform PWA application name"
  type        = string
  validation {
    condition     = length(var.app_name) >= 2 && length(var.app_name) <= 32 && can(regex("^[a-z0-9-]+$", var.app_name))
    error_message = "app_name must be 2-32 characters and contain only lowercase letters, numbers, and hyphens."
  }
}

variable "web_name" {
  description = "DigitalOcean App Platform Control Centre application name"
  type        = string
  validation {
    condition     = length(var.web_name) >= 2 && length(var.web_name) <= 32 && can(regex("^[a-z0-9-]+$", var.web_name))
    error_message = "web_name must be 2-32 characters and contain only lowercase letters, numbers, and hyphens."
  }
}

variable "app_domain" {
  description = "Full public domain for the mobile/PWA application"
  type        = string
}

variable "web_domain" {
  description = "Full public domain for the Control Centre"
  type        = string
}

variable "env_b64" {
  description = "Base64 encoded version of .env for conductor and couchdb containing COUCHDB_PASSWORD"
}

variable "repository" {
  description = "GitHub repository containing the webapps"
  type        = string
  default     = "FAIMS/FAIMS3"
  validation {
    condition     = can(regex("^[^/]+/[^/]+$", var.repository))
    error_message = "repository must use owner/repository format."
  }
}

variable "branch" {
  description = "Git branch used to build the webapps"
  type        = string
  default     = "main"
  validation {
    condition     = trimspace(var.branch) != ""
    error_message = "branch must be non-empty."
  }
}

variable "deploy_on_push" {
  description = "Whether App Platform redeploys automatically on source pushes"
  type        = bool
  default     = false
}

variable "source_dir" {
  description = "Repository directory used as the static-site source"
  type        = string
  default     = "/"
}

variable "app_output_dir" {
  description = "PWA build output directory"
  type        = string
  validation {
    condition     = trimspace(var.app_output_dir) != ""
    error_message = "app_output_dir must be non-empty."
  }
}

variable "web_output_dir" {
  description = "Control Centre build output directory"
  type        = string
  validation {
    condition     = trimspace(var.web_output_dir) != ""
    error_message = "web_output_dir must be non-empty."
  }
}
