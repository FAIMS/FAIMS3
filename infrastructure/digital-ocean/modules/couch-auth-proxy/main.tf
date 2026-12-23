locals {
  env = {
    COUCH_URL                      = var.couch_url
    ACL_DB_INCLUDE                 = "/^data-/"
    ACL_ROUTE_INCLUDE              = "pouch-sync,session,root"
    ACL_AUTO_INSTALL               = "true"
    ACL_REQUIRE_CREATOR            = "true"
    ACL_FIELD_ID_CREATOR           = "created_by"
    ACL_FIELD_ID_INHERIT           = "record_id"
    COUCH_PRELOAD_DB_INCLUDE       = "/^data-/"
    AUTH_RESOLVE_VIA_COUCH_SESSION = "true"
    CORS_ORIGINS                   = join(",", var.cors_origins)
    PORT                           = "8000"
    HOST                           = "0.0.0.0"
  }
}

resource "digitalocean_app" "couch_auth_proxy" {
  count = var.enabled ? 1 : 0

  spec {
    name   = var.app_name
    region = var.region

    domain {
      name = var.couch_domain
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
      name               = "couch-auth-proxy"
      http_port          = 8000
      instance_count     = var.instance_count
      instance_size_slug = var.instance_size

      image {
        registry_type        = var.image_registry_type
        registry             = var.image_registry
        repository           = var.image_repository
        tag                  = var.image_tag
        registry_credentials = var.registry_credentials
      }

      dynamic "env" {
        for_each = local.env
        content {
          key   = env.key
          value = env.value
        }
      }

      env {
        key   = "COUCH_ADMIN_USER"
        value = var.couch_admin_user
        type  = "SECRET"
      }

      env {
        key   = "COUCH_ADMIN_PASSWORD"
        value = var.couch_admin_password
        type  = "SECRET"
      }

      health_check {
        http_path             = "/_couch-auth-proxy/health"
        initial_delay_seconds = 20
        period_seconds        = 30
      }
    }
  }
}
