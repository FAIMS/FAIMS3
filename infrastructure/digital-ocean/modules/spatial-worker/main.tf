# Temporary migration shim for the standalone worker resource.
# The deployment root passes enabled=false so Terraform can destroy the old
# module resource and its provider configuration can then be retired.
locals {
  env = var.enabled ? {
    for line in split("\n", base64decode(var.env_b64)) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && !startswith(line, "#") && line != ""
  } : {}

  secret_env = var.enabled ? {
    for line in split("\n", base64decode(var.secret_env_b64)) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && !startswith(line, "#") && line != ""
  } : {}
}

resource "digitalocean_app" "spatial_worker" {
  count = var.enabled ? 1 : 0

  spec {
    name   = "sworker-${replace(var.deployment_domain, ".", "-")}"
    region = var.region

    worker {
      name               = var.worker_name
      instance_count     = 1
      instance_size_slug = var.instance_size
      run_command        = "node entrypoints/spatialWorker.js --poll"

      image {
        registry_type        = var.conductor_registry_type
        registry             = var.conductor_registry
        repository           = var.conductor_repository
        tag                  = var.conductor_docker_image_tag
        registry_credentials = var.registry_credentials
      }

      dynamic "env" {
        for_each = local.env
        content {
          key   = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.secret_env
        content {
          key   = env.key
          value = env.value
          type  = "SECRET"
        }
      }
    }
  }
}
