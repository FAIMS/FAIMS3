locals {
  config_core = jsondecode(file("${var.config_dir}/core.json"))
  do_config   = jsondecode(file("${var.config_dir}/do.json"))

  contact_email                 = try(local.config_core.support.supportEmail, try(local.do_config.contact_email, "support@example.com"))
  base_domain                   = local.config_core.domains.base
  api_domain                    = "${local.config_core.domains.services.conductor}.${local.base_domain}"
  app_domain                    = "${local.config_core.domains.services.app}.${local.base_domain}"
  couch_domain                  = "${local.config_core.domains.services.couch}.${local.base_domain}"
  couch_internal_domain         = "couchdb-lb.internal.${local.base_domain}"
  couch_droplet_internal_domain = "couchdb.internal.${local.base_domain}"
  docs_domain                   = "${local.config_core.domains.services.docs}.${local.base_domain}"
  web_domain                    = "${local.config_core.domains.services.web}.${local.base_domain}"
  region                        = try(local.do_config.region, "syd1")

  conductor_image_tag      = try(local.do_config.conductor.imageTag, "replace-with-pinned-tag")
  conductor_registry_type  = try(local.do_config.conductor.image.registryType, "GHCR")
  conductor_registry       = try(local.do_config.conductor.image.registry, "faims")
  conductor_repository     = try(local.do_config.conductor.image.repository, "faims3-api")
  conductor_size           = try(local.do_config.conductor.instanceSize, "basic-m")
  couch_auth_proxy_enabled = try(local.do_config.couchAuthProxy.enabled, false)
  couch_auth_proxy_size    = try(local.do_config.couchAuthProxy.instanceSize, "basic-s")
  couch_auth_proxy_count   = try(local.do_config.couchAuthProxy.instanceCount, 2)
  couch_auth_proxy_image_tag = try(
    local.do_config.couchAuthProxy.imageTag,
    "2.1.0"
  )
  couch_auth_proxy_registry_type = try(
    local.do_config.couchAuthProxy.image.registryType,
    "GHCR"
  )
  couch_auth_proxy_registry = try(
    local.do_config.couchAuthProxy.image.registry,
    "peterbaker0"
  )
  couch_auth_proxy_repository = try(
    local.do_config.couchAuthProxy.image.repository,
    "couch-auth-proxy"
  )
  couch_droplet_size       = try(local.do_config.couch.dropletSize, "s-2vcpu-4gb-intel")
  couch_droplet_image      = local.do_config.couch.dropletImage
  couchdb_version          = local.do_config.couch.version
  couch_volume_size        = try(local.do_config.couch.volumeSize, 400)
  couch_volume_snapshot_id = try(local.do_config.couch.snapshotId, "")
  couch_swap_size_gib      = try(local.do_config.couch.swapSize, 1)
  couch_admin_ssh_cidrs    = try(local.do_config.couch.adminSshCidrs, [])
  couch_certificate_name   = try(local.do_config.couch.certificateName, "")
  webapps_repository       = try(local.do_config.webapps.repository, "FAIMS/FAIMS3")
  webapps_branch           = try(local.do_config.webapps.branch, "main")
  webapps_deploy_on_push   = try(local.do_config.webapps.deployOnPush, false)
  webapps_source_dir       = try(local.do_config.webapps.sourceDir, "/")
  webapps_app_output_dir   = try(local.do_config.webapps.appOutputDir, "app/build")
  webapps_web_output_dir   = try(local.do_config.webapps.webOutputDir, "web/dist")
  docs_repository          = try(local.do_config.docs.repository, "FAIMS/FAIMS3")
  docs_branch              = try(local.do_config.docs.branch, "main")
  backup_on_calendar       = try(local.do_config.backup.schedule.onCalendar, "daily")
  backup_randomized_delay_seconds = try(
    local.do_config.backup.schedule.randomizedDelayMinutes * 60,
    900
  )
  backup_keep_daily                      = try(local.do_config.backup.retention.daily, 7)
  backup_keep_weekly                     = try(local.do_config.backup.retention.weekly, 4)
  backup_keep_monthly                    = try(local.do_config.backup.retention.monthly, 12)
  backup_tag                             = try(local.do_config.backup.tag, "couchdb-backup")
  backup_log_dir                         = try(local.do_config.backup.logDir, "/var/log/couchdb-backup")
  spatial_capacity_enabled               = try(local.do_config.spatialCapacity.provider, "") == "DO_APP_PLATFORM"
  spatial_capacity_worker_name           = try(local.do_config.spatialCapacity.doApp.workerName, "spatial-worker")
  spatial_capacity_manager_size          = try(local.do_config.spatialCapacity.managerInstanceSize, "basic-xxs")
  spatial_capacity_worker_size           = try(local.do_config.spatialCapacity.workerInstanceSize, "basic-s")
  spatial_capacity_worker_delete_idle_ms = try(local.do_config.spatialCapacity.workerDeleteIdleMs, 300000)
  ttl_cleanup_enabled                    = try(local.do_config.ttlCleanup.enabled, false)
  ttl_cleanup_instance_size              = try(local.do_config.ttlCleanup.instanceSize, "basic-xxs")
  ttl_cleanup_dry_run                    = try(local.do_config.ttlCleanup.dryRun, true)
  ttl_cleanup_compact                    = try(local.do_config.ttlCleanup.compact, false)
  ttl_cleanup_include_long_lived         = try(local.do_config.ttlCleanup.includeLongLived, false)
  ttl_cleanup_delete_exhausted_invites   = try(local.do_config.ttlCleanup.deleteExhaustedInvites, false)
  ttl_cleanup_grace_ms                   = try(local.do_config.ttlCleanup.graceMs, null)
  ttl_cleanup_batch_size                 = try(local.do_config.ttlCleanup.batchSize, 100)
  ttl_cleanup_args = concat(
    local.ttl_cleanup_dry_run ? ["--dry-run"] : [],
    local.ttl_cleanup_compact ? ["--compact"] : [],
    local.ttl_cleanup_include_long_lived ? ["--include-longlived"] : [],
    local.ttl_cleanup_delete_exhausted_invites ? ["--delete-exhausted-invites"] : [],
    local.ttl_cleanup_grace_ms != null ? ["--grace-ms ${local.ttl_cleanup_grace_ms}"] : [],
    ["--batch-size ${local.ttl_cleanup_batch_size}"]
  )

  generated_api_env  = module.config_api.env
  generated_apps_env = module.config_apps.env

  generated_api_public_env = module.config_api.public_env
  generated_api_secret_env = module.config_api.secret_env

  api_public_env_map_from_config = {
    for line in split("\n", local.generated_api_public_env) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && !startswith(line, "#") && trimspace(line) != ""
  }

  api_secret_env_map_from_config = {
    for line in split("\n", local.generated_api_secret_env) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && trimspace(line) != ""
  }

  backend_public_env_map = merge(local.api_public_env_map_from_config, {
    KEY_SOURCE               = "ENV"
    COUCHDB_INTERNAL_URL     = local.couch_auth_proxy_enabled ? "http://${local.couch_internal_domain}" : "https://${local.couch_domain}"
    COUCHDB_PUBLIC_URL       = "https://${local.couch_domain}"
    COUCH_AUTH_PROXY_ENABLED = local.couch_auth_proxy_enabled ? "true" : "false"
    COUCHDB_EXTERNAL_PORT    = "443"
    CONDUCTOR_EXTERNAL_PORT  = "443"
  })

  backend_secret_env_map = merge(local.api_secret_env_map_from_config, {
    PRIVATE_SIGNING_KEY = module.do_secrets.signing_private_key
    PUBLIC_SIGNING_KEY  = module.do_secrets.signing_public_key
  })

  # Keep App Platform names within its 32-character limit. Preserve a readable
  # prefix and append a short hash so long or differing domains remain distinct.
  spatial_capacity_app_name_default = "cm-${substr(replace(lower(local.base_domain), ".", "-"), 0, 21)}-${substr(sha1(lower(local.base_domain)), 0, 7)}"
  spatial_capacity_app_name = try(
    local.do_config.appNames.capacityManager,
    try(
      local.do_config.spatialCapacity.appName,
      substr(local.spatial_capacity_app_name_default, 0, 32)
    )
  )
  spatial_worker_app_id = local.spatial_capacity_enabled ? null : try(local.do_config.spatialCapacity.doApp.appId, null)

  app_platform_domain_seed           = substr(replace(lower(local.base_domain), ".", "-"), 0, 15)
  app_platform_name_api              = try(local.do_config.appNames.api, substr("api-${local.app_platform_domain_seed}-${substr(sha1("api-${lower(local.base_domain)}"), 0, 7)}", 0, 32))
  app_platform_name_app              = try(local.do_config.appNames.app, substr("app-${local.app_platform_domain_seed}-${substr(sha1("app-${lower(local.base_domain)}"), 0, 7)}", 0, 32))
  app_platform_name_web              = try(local.do_config.appNames.web, substr("web-${local.app_platform_domain_seed}-${substr(sha1("web-${lower(local.base_domain)}"), 0, 7)}", 0, 32))
  app_platform_name_docs             = try(local.do_config.appNames.docs, substr("docs-${local.app_platform_domain_seed}-${substr(sha1("docs-${lower(local.base_domain)}"), 0, 7)}", 0, 32))
  app_platform_name_couch_auth_proxy = try(local.do_config.appNames.couchAuthProxy, substr("proxy-${local.app_platform_domain_seed}-${substr(sha1("proxy-${lower(local.base_domain)}"), 0, 7)}", 0, 32))
  spatial_worker_app_name            = substr("sw-${local.app_platform_domain_seed}-${substr(sha1("worker-${lower(local.base_domain)}"), 0, 7)}", 0, 32)

  do_capacity_public_env_map = {
    for key, value in {
      CAPACITY_PROVIDER                 = local.spatial_capacity_enabled ? "DO_APP_PLATFORM" : try(local.do_config.spatialCapacity.provider, null)
      CAPACITY_DO_APP_ID                = local.spatial_worker_app_id
      CAPACITY_DO_APP_NAME              = local.spatial_capacity_enabled ? local.spatial_capacity_app_name : null
      CAPACITY_DO_WORKER_APP_NAME       = local.spatial_capacity_enabled ? local.spatial_worker_app_name : null
      CAPACITY_DO_WORKER_NAME           = local.spatial_capacity_worker_name
      CAPACITY_DO_WORKER_INSTANCE_SIZE  = local.spatial_capacity_worker_size
      CAPACITY_DO_WORKER_DELETE_IDLE_MS = local.spatial_capacity_worker_delete_idle_ms
      CAPACITY_DO_API_BASE_URL          = try(local.do_config.spatialCapacity.doApp.apiBaseUrl, null)
      CAPACITY_DO_RETRY_MAX_ATTEMPTS    = try(local.do_config.spatialCapacity.doApp.retryMaxAttempts, null)
      CAPACITY_DO_RETRY_BASE_DELAY_MS   = try(local.do_config.spatialCapacity.doApp.retryBaseDelayMs, null)
    } : key => tostring(value)
    if value != null && trimspace(tostring(value)) != ""
  }

  do_capacity_secret_env_map = {
    for key, value in {
      CAPACITY_DO_API_TOKEN = module.do_secrets.do_capacity_api_token
    } : key => tostring(value)
    if trimspace(tostring(value)) != ""
  }

  maintenance_secret_env_map = {
    for key, value in {
      TTL_CLEANUP_NOTIFY_REPORT_WEBHOOK = module.do_secrets.maintenance_report_webhook
      TTL_CLEANUP_NOTIFY_ALERT_WEBHOOK  = module.do_secrets.maintenance_alert_webhook
    } : key => tostring(value)
    if trimspace(tostring(value)) != ""
  }

  api_public_env_map = merge(local.api_public_env_map_from_config, local.do_capacity_public_env_map)
  api_secret_env_map = merge(
    local.api_secret_env_map_from_config,
    local.do_capacity_secret_env_map,
    local.maintenance_secret_env_map
  )
  api_env_map = merge(local.api_public_env_map, local.api_secret_env_map)

  rendered_api_public_env = join("\n", [for k in sort(keys(local.api_public_env_map)) : "${k}=${local.api_public_env_map[k]}"])
  rendered_api_secret_env = join("\n", [for k in sort(keys(local.api_secret_env_map)) : "${k}=${local.api_secret_env_map[k]}"])

  capacity_manager_public_env_map = merge(local.backend_public_env_map, local.do_capacity_public_env_map)
  capacity_manager_secret_env_map = merge(local.backend_secret_env_map, local.do_capacity_secret_env_map)

  rendered_capacity_manager_public_env = join("\n", [for k in sort(keys(local.capacity_manager_public_env_map)) : "${k}=${local.capacity_manager_public_env_map[k]}"])
  rendered_capacity_manager_secret_env = join("\n", [for k in sort(keys(local.capacity_manager_secret_env_map)) : "${k}=${local.capacity_manager_secret_env_map[k]}"])

  rendered_spatial_worker_public_env = join("\n", [for k in sort(keys(local.backend_public_env_map)) : "${k}=${local.backend_public_env_map[k]}"])
  rendered_spatial_worker_secret_env = join("\n", [for k in sort(keys(local.backend_secret_env_map)) : "${k}=${local.backend_secret_env_map[k]}"])

  apps_public_env_map = {
    for line in split("\n", module.config_apps.public_env) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && trimspace(line) != ""
  }

  docs_env_map = merge(local.apps_public_env_map, {
    for k, v in local.api_public_env_map :
    k => v
    if contains(["ANDROID_APP_PUBLIC_URL", "IOS_APP_PUBLIC_URL"], k)
  })

  couchdb_internal_url = module.couchdb.internal_url
  couchdb_public_url   = "https://${local.couch_domain}"
}

data "digitalocean_vpc" "deployment" {
  region = local.region
}

module "config_api" {
  source     = "../config"
  config_dir = var.config_dir
  platform   = "api"
}

module "config_apps" {
  source     = "../config"
  config_dir = var.config_dir
  platform   = "apps"
}

module "do_secrets" {
  source     = "../do-secrets"
  config_dir = var.config_dir
}

module "couchdb" {
  source                        = "../couchdb"
  deployment_domain             = local.base_domain
  couch_domain                  = local.couch_domain
  couch_internal_domain         = local.couch_internal_domain
  couch_droplet_internal_domain = local.couch_droplet_internal_domain
  couch_auth_proxy_enabled      = local.couch_auth_proxy_enabled
  vpc_uuid                      = data.digitalocean_vpc.deployment.id
  admin_ssh_cidrs               = local.couch_admin_ssh_cidrs
  cookie_secret                 = local.api_env_map.FAIMS_COOKIE_SECRET
  couchdb_user                  = local.api_env_map.COUCHDB_USER
  couchdb_password              = local.api_env_map.COUCHDB_PASSWORD
  backup_endpoint               = local.do_config.backup.endpoint
  backup_bucket                 = local.do_config.backup.bucket
  backup_on_calendar            = local.backup_on_calendar
  backup_randomized_delay_sec   = local.backup_randomized_delay_seconds
  backup_keep_daily             = local.backup_keep_daily
  backup_keep_weekly            = local.backup_keep_weekly
  backup_keep_monthly           = local.backup_keep_monthly
  backup_tag                    = local.backup_tag
  backup_log_dir                = local.backup_log_dir
  backup_access_key_id          = module.do_secrets.backup_access_key_id
  backup_secret_access_key      = module.do_secrets.backup_secret_access_key
  restic_password               = module.do_secrets.restic_password
  backup_report_webhook         = module.do_secrets.maintenance_report_webhook
  backup_alert_webhook          = module.do_secrets.maintenance_alert_webhook
  do_token                      = var.do_token
  region                        = local.region
  droplet_size                  = local.couch_droplet_size
  droplet_image                 = local.couch_droplet_image
  couchdb_version               = local.couchdb_version
  couchdb_volume_size           = local.couch_volume_size
  couchdb_volume_snapshot_id    = local.couch_volume_snapshot_id
  swap_size_gib                 = local.couch_swap_size_gib
  certificate_name              = local.couch_certificate_name
}

module "couch_auth_proxy" {
  source = "../couch-auth-proxy"

  enabled    = local.couch_auth_proxy_enabled
  depends_on = [module.couchdb]

  app_name          = local.app_platform_name_couch_auth_proxy
  region            = local.region
  deployment_domain = local.base_domain
  couch_domain      = local.couch_domain
  vpc_id            = data.digitalocean_vpc.deployment.id
  couch_url         = module.couchdb.internal_url
  instance_size     = local.couch_auth_proxy_size
  instance_count    = local.couch_auth_proxy_count

  image_registry_type = local.couch_auth_proxy_registry_type
  image_registry      = local.couch_auth_proxy_registry
  image_repository    = local.couch_auth_proxy_repository
  image_tag           = local.couch_auth_proxy_image_tag

  couch_admin_user     = local.api_env_map.COUCHDB_USER
  couch_admin_password = local.api_env_map.COUCHDB_PASSWORD
  cors_origins = [
    "https://${local.app_domain}",
    "https://${local.web_domain}",
    "https://localhost",
    "capacitor://localhost",
    "${local.config_core.android.appId}://localhost",
  ]

  registry_credentials = var.registry_credentials
}

resource "terraform_data" "couchdb_ready" {
  triggers_replace = [
    module.couchdb.droplet_id,
    module.couchdb.load_balancer_id,
    module.couchdb.load_balancer_ip,
    local.couch_auth_proxy_enabled ? local.couch_domain : module.couchdb.internal_url,
  ]

  depends_on = [module.couchdb, module.couch_auth_proxy]

  provisioner "local-exec" {
    command = <<-EOT
      set -eu
      attempt=1
      while [ "$attempt" -le 120 ]; do
        if [ "$COUCH_AUTH_PROXY_ENABLED" = "true" ]; then
          curl --fail --silent --show-error \
            --connect-timeout 5 --max-time 10 \
            "$COUCHDB_HEALTH_URL/_couch-auth-proxy/health" >/dev/null && healthy=true
        else
          curl --fail --silent --show-error \
            --noproxy "*" \
            --connect-timeout 5 --max-time 10 \
            --resolve "$COUCHDB_HEALTH_HOST:443:$COUCHDB_LOAD_BALANCER_IP" \
            "$COUCHDB_HEALTH_URL/" >/dev/null && healthy=true
        fi
        if [ "$${healthy:-false}" = "true" ]; then
          echo "CouchDB public endpoint is reachable"
          exit 0
        fi
        echo "Waiting for CouchDB load balancer readiness ($attempt/120)"
        sleep 10
        attempt=$((attempt + 1))
      done
      echo "CouchDB did not become reachable through the load balancer within 20 minutes" >&2
      exit 1
    EOT

    environment = {
      COUCH_AUTH_PROXY_ENABLED = tostring(local.couch_auth_proxy_enabled)
      COUCHDB_HEALTH_URL       = local.couch_auth_proxy_enabled ? "https://${local.couch_domain}" : module.couchdb.internal_url
      COUCHDB_HEALTH_HOST      = local.couch_domain
      COUCHDB_LOAD_BALANCER_IP = module.couchdb.load_balancer_ip
    }
  }
}

module "apps" {
  source = "../webapps"

  deployment_domain = local.base_domain
  app_name          = local.app_platform_name_app
  web_name          = local.app_platform_name_web
  app_domain        = local.app_domain
  web_domain        = local.web_domain
  env_b64           = base64encode(local.generated_apps_env)
  do_token          = var.do_token
  region            = local.region
  repository        = local.webapps_repository
  branch            = local.webapps_branch
  deploy_on_push    = local.webapps_deploy_on_push
  source_dir        = local.webapps_source_dir
  app_output_dir    = local.webapps_app_output_dir
  web_output_dir    = local.webapps_web_output_dir
}

module "api" {
  source                     = "../api"
  deployment_domain          = local.base_domain
  app_name                   = local.app_platform_name_api
  api_domain                 = local.api_domain
  couchdb_public_url         = local.couchdb_public_url
  couchdb_internal_url       = local.couchdb_internal_url
  couch_auth_proxy_enabled   = local.couch_auth_proxy_enabled
  couchdb_readiness_token    = terraform_data.couchdb_ready.id
  contact_email              = local.contact_email
  do_token                   = var.do_token
  conductor_env_b64          = base64encode(local.rendered_api_public_env)
  conductor_secret_env_b64   = base64encode(local.rendered_api_secret_env)
  signing_private_key        = module.do_secrets.signing_private_key
  signing_public_key         = module.do_secrets.signing_public_key
  region                     = local.region
  vpc_id                     = data.digitalocean_vpc.deployment.id
  instance_size              = local.conductor_size
  ttl_cleanup_enabled        = local.ttl_cleanup_enabled
  ttl_cleanup_instance_size  = local.ttl_cleanup_instance_size
  ttl_cleanup_args           = local.ttl_cleanup_args
  registry_credentials       = var.registry_credentials
  conductor_registry_type    = local.conductor_registry_type
  conductor_registry         = local.conductor_registry
  conductor_repository       = local.conductor_repository
  conductor_docker_image_tag = local.conductor_image_tag
}

module "capacity_manager" {
  source = "../capacity-manager"

  enabled                    = local.spatial_capacity_enabled
  deployment_domain          = local.base_domain
  do_token                   = var.do_token
  region                     = local.region
  vpc_id                     = data.digitalocean_vpc.deployment.id
  env_b64                    = base64encode(local.rendered_capacity_manager_public_env)
  secret_env_b64             = base64encode(local.rendered_capacity_manager_secret_env)
  app_name                   = local.spatial_capacity_app_name
  worker_app_name            = local.spatial_worker_app_name
  worker_name                = local.spatial_capacity_worker_name
  do_api_token               = module.do_secrets.do_capacity_api_token
  do_api_base_url            = try(local.do_config.spatialCapacity.doApp.apiBaseUrl, null)
  do_retry_max_attempts      = try(local.do_config.spatialCapacity.doApp.retryMaxAttempts, null)
  do_retry_base_delay_ms     = try(local.do_config.spatialCapacity.doApp.retryBaseDelayMs, null)
  instance_size              = local.spatial_capacity_manager_size
  worker_instance_size       = local.spatial_capacity_worker_size
  worker_delete_idle_ms      = local.spatial_capacity_worker_delete_idle_ms
  registry_credentials       = var.registry_credentials
  conductor_registry_type    = local.conductor_registry_type
  conductor_registry         = local.conductor_registry
  conductor_repository       = local.conductor_repository
  conductor_docker_image_tag = local.conductor_image_tag
}


module "documentation" {
  source              = "../documentation"
  deployment_domain   = local.base_domain
  app_name            = local.app_platform_name_docs
  docs_domain         = local.docs_domain
  env_b64             = base64encode(join("\n", [for k in sort(keys(local.docs_env_map)) : "${k}=${local.docs_env_map[k]}"]))
  do_token            = var.do_token
  region              = local.region
  docs_repository     = local.docs_repository
  docs_branch         = local.docs_branch
  docs_source_dir     = "docs"
  docs_output_dir     = "user/_build/html"
  docs_build_command  = "cd user && make html"
  docs_deploy_on_push = false
}
