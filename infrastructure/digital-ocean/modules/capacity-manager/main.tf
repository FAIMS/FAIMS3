locals {
  generated_env = { for line in split("\n", base64decode(var.env_b64)) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && !startswith(line, "#") && line != ""
  }
  generated_secret_env = { for line in split("\n", base64decode(var.secret_env_b64)) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && !startswith(line, "#") && line != ""
  }

  env = merge(local.generated_env, {
    CAPACITY_PROVIDER           = "DO_APP_PLATFORM"
    CAPACITY_DO_APP_NAME        = var.app_name
    CAPACITY_DO_WORKER_NAME     = var.worker_name
    SPATIAL_WORKER_IDLE_EXIT_MS = "0"
    }, var.do_api_base_url != null ? {
    CAPACITY_DO_API_BASE_URL = var.do_api_base_url
    } : {}, var.do_retry_max_attempts != null ? {
    CAPACITY_DO_RETRY_MAX_ATTEMPTS = tostring(var.do_retry_max_attempts)
    } : {}, var.do_retry_base_delay_ms != null ? {
    CAPACITY_DO_RETRY_BASE_DELAY_MS = tostring(var.do_retry_base_delay_ms)
  } : {})

  secret_env = merge(local.generated_secret_env, {
    CAPACITY_DO_API_TOKEN = var.do_api_token
  })
}

resource "digitalocean_app" "capacity_manager" {
  count = var.enabled ? 1 : 0

  spec {
    name   = var.app_name
    region = var.region

    alert {
      rule = "DEPLOYMENT_FAILED"
    }

    worker {
      name               = "capacity-manager"
      instance_count     = 1
      instance_size_slug = var.instance_size
      run_command        = "node entrypoints/capacityManager.js"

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

    worker {
      name               = var.worker_name
      instance_count     = 1
      instance_size_slug = var.worker_instance_size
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

  lifecycle {
    precondition {
      condition     = !var.enabled || (length(var.app_name) >= 2 && length(var.app_name) <= 32)
      error_message = "The DigitalOcean capacity-manager app name must be 2-32 characters."
    }
    ignore_changes = [spec[0].worker[1].instance_count]
  }
}
