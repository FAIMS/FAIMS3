locals {
  config_core = jsondecode(file("${var.config_dir}/core.json"))
  do_config   = jsondecode(file("${var.config_dir}/do.json"))

  contact_email = try(local.config_core.support.supportEmail, try(local.do_config.contact_email, "support@example.com"))
  base_domain   = local.config_core.domains.base
  api_domain    = "${local.config_core.domains.services.conductor}.${local.base_domain}"
  app_domain    = "${local.config_core.domains.services.app}.${local.base_domain}"
  couch_domain  = "${local.config_core.domains.services.couch}.${local.base_domain}"
  docs_domain   = "${local.config_core.domains.services.docs}.${local.base_domain}"
  web_domain    = "${local.config_core.domains.services.web}.${local.base_domain}"
  region        = try(local.do_config.region, "syd1")

  conductor_image_tag      = try(local.do_config.conductor.imageTag, "replace-with-pinned-tag")
  conductor_registry_type  = try(local.do_config.conductor.image.registryType, "GHCR")
  conductor_registry       = try(local.do_config.conductor.image.registry, "faims")
  conductor_repository     = try(local.do_config.conductor.image.repository, "faims3-api")
  conductor_size           = try(local.do_config.conductor.instanceSize, "basic-m")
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
  backup_keep_daily   = try(local.do_config.backup.retention.daily, 7)
  backup_keep_weekly  = try(local.do_config.backup.retention.weekly, 4)
  backup_keep_monthly = try(local.do_config.backup.retention.monthly, 12)
  backup_tag          = try(local.do_config.backup.tag, "couchdb-backup")
  backup_log_dir      = try(local.do_config.backup.logDir, "/var/log/couchdb-backup")

  generated_api_env  = module.config_api.env
  generated_apps_env = module.config_apps.env

  api_env_map = {
    for line in split("\n", local.generated_api_env) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && !startswith(line, "#") && trimspace(line) != ""
  }

  api_public_env_map = {
    for line in split("\n", module.config_api.public_env) :
    split("=", line)[0] => join("=", slice(split("=", line), 1, length(split("=", line))))
    if length(split("=", line)) >= 2 && trimspace(line) != ""
  }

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
  source                      = "../couchdb"
  deployment_domain           = local.base_domain
  couch_domain                = local.couch_domain
  admin_ssh_cidrs             = local.couch_admin_ssh_cidrs
  cookie_secret               = local.api_env_map.FAIMS_COOKIE_SECRET
  couchdb_user                = local.api_env_map.COUCHDB_USER
  couchdb_password            = local.api_env_map.COUCHDB_PASSWORD
  backup_endpoint             = local.do_config.backup.endpoint
  backup_bucket               = local.do_config.backup.bucket
  backup_on_calendar          = local.backup_on_calendar
  backup_randomized_delay_sec = local.backup_randomized_delay_seconds
  backup_keep_daily           = local.backup_keep_daily
  backup_keep_weekly          = local.backup_keep_weekly
  backup_keep_monthly         = local.backup_keep_monthly
  backup_tag                  = local.backup_tag
  backup_log_dir              = local.backup_log_dir
  backup_access_key_id        = module.do_secrets.backup_access_key_id
  backup_secret_access_key    = module.do_secrets.backup_secret_access_key
  restic_password             = module.do_secrets.restic_password
  do_token                    = var.do_token
  region                      = local.region
  droplet_size                = local.couch_droplet_size
  droplet_image               = local.couch_droplet_image
  couchdb_version             = local.couchdb_version
  couchdb_volume_size         = local.couch_volume_size
  couchdb_volume_snapshot_id  = local.couch_volume_snapshot_id
  swap_size_gib               = local.couch_swap_size_gib
  certificate_name            = local.couch_certificate_name
}

resource "terraform_data" "couchdb_ready" {
  triggers_replace = [
    module.couchdb.droplet_id,
    module.couchdb.load_balancer_id,
    module.couchdb.load_balancer_ip,
    local.couch_domain,
  ]

  depends_on = [module.couchdb]

  provisioner "local-exec" {
    command = <<-EOT
      set -eu
      attempt=1
      while [ "$attempt" -le 120 ]; do
        if curl --fail --silent --show-error \
          --noproxy "*" \
          --connect-timeout 5 --max-time 10 \
          --resolve "$COUCHDB_HEALTH_HOST:443:$COUCHDB_LOAD_BALANCER_IP" \
          "$COUCHDB_HEALTH_URL/" >/dev/null; then
          echo "CouchDB is reachable through the load balancer at $COUCHDB_LOAD_BALANCER_IP"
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
      COUCHDB_HEALTH_URL       = "https://${local.couch_domain}"
      COUCHDB_HEALTH_HOST      = local.couch_domain
      COUCHDB_LOAD_BALANCER_IP = module.couchdb.load_balancer_ip
    }
  }
}

module "apps" {
  source = "../webapps"

  deployment_domain = local.base_domain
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
  api_domain                 = local.api_domain
  couchdb_public_url         = "https://${local.couch_domain}"
  couchdb_readiness_token    = terraform_data.couchdb_ready.id
  contact_email              = local.contact_email
  do_token                   = var.do_token
  conductor_env_b64          = base64encode(module.config_api.public_env)
  conductor_secret_env_b64   = base64encode(module.config_api.secret_env)
  signing_private_key        = module.do_secrets.signing_private_key
  signing_public_key         = module.do_secrets.signing_public_key
  region                     = local.region
  instance_size              = local.conductor_size
  registry_credentials       = var.registry_credentials
  conductor_registry_type    = local.conductor_registry_type
  conductor_registry         = local.conductor_registry
  conductor_repository       = local.conductor_repository
  conductor_docker_image_tag = local.conductor_image_tag
}

module "documentation" {
  source              = "../documentation"
  deployment_domain   = local.base_domain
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
