locals {
  # Read environment variables from base64 encoded file
  generated_env = { for line in split("\n", base64decode(var.conductor_env_b64)) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && !startswith(line, "#") && line != ""
  }
  generated_secret_env = { for line in split("\n", base64decode(var.conductor_secret_env_b64)) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && !startswith(line, "#") && line != ""
  }
  env = merge(local.generated_env, {
    # always use the ENV source for signing keys
    KEY_SOURCE               = "ENV"
    COUCHDB_INTERNAL_URL     = var.couchdb_internal_url
    COUCHDB_PUBLIC_URL       = var.couchdb_public_url
    COUCH_AUTH_PROXY_ENABLED = var.couch_auth_proxy_enabled ? "true" : "false"
    COUCHDB_EXTERNAL_PORT    = "443"
    CONDUCTOR_EXTERNAL_PORT  = "443"
    }, trimspace(var.couch_auth_proxy_internal_url) != "" ? {
    COUCH_AUTH_PROXY_INTERNAL_URL = trimspace(var.couch_auth_proxy_internal_url)
  } : {})
  secret_env = merge(local.generated_secret_env, {
    PRIVATE_SIGNING_KEY = var.signing_private_key
    PUBLIC_SIGNING_KEY  = var.signing_public_key
  })
  ttl_cleanup_run_command = join(" ", concat(["node scripts/ttlCleanup.js"], var.ttl_cleanup_args))
}

resource "digitalocean_app" "conductor_app_service" {
  spec {
    name   = var.app_name
    region = var.region

    domain {
      name = var.api_domain
      type = "PRIMARY"
      zone = var.deployment_domain
    }

    vpc {
      id = var.vpc_id
    }

    alert {
      rule = "DEPLOYMENT_FAILED"
    }

    alert {
      rule = "DOMAIN_FAILED"
    }

    service {
      name      = "api-service"
      http_port = tonumber(local.env.CONDUCTOR_INTERNAL_PORT)
      image {
        registry_type        = var.conductor_registry_type
        registry             = var.conductor_registry
        repository           = var.conductor_repository
        tag                  = var.conductor_docker_image_tag
        registry_credentials = var.registry_credentials
      }
      instance_size_slug = var.instance_size
      # Add environment variables for build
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

      health_check {
        http_path             = "/up"
        initial_delay_seconds = 60
        period_seconds        = 120
      }

    }

    dynamic "job" {
      for_each = var.ttl_cleanup_enabled ? [1] : []
      content {
        name               = "ttl-cleanup"
        kind               = "POST_DEPLOY"
        instance_count     = 1
        instance_size_slug = var.ttl_cleanup_instance_size
        run_command        = local.ttl_cleanup_run_command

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

  lifecycle {
    precondition {
      condition     = trimspace(var.couchdb_readiness_token) != ""
      error_message = "CouchDB must be reachable before deploying the API."
    }
  }
}