output "generated_api_public_env" {
  description = "Generated API environment values that do not originate from secrets.enc.json"
  value       = local.api_public_env_map
}

output "generated_apps_public_env" {
  description = "Generated app and web environment values that do not originate from secrets.enc.json"
  value       = local.apps_public_env_map
}

output "generated_api_secret_env_keys" {
  description = "Names of API environment values sourced from secrets overlays"
  value       = sort(keys(local.api_secret_env_map))
}

output "generated_apps_secret_env_keys" {
  description = "Names of app and web environment values sourced from secrets.enc.json"
  value       = module.config_apps.secret_env_keys
}

output "couchdb_backup_timer_configuration" {
  description = "Effective non-secret CouchDB backup timer and retention configuration"
  value       = module.couchdb.backup_timer_configuration
}

output "spatial_worker_app_id" {
  description = "DigitalOcean app ID for the combined app hosting the spatial worker (null when not managed by this stack)"
  value       = local.spatial_capacity_enabled ? module.capacity_manager.app_id : null
}

output "capacity_manager_app_id" {
  description = "DigitalOcean app ID for the managed capacity-manager app (null when not managed by this stack)"
  value       = local.spatial_capacity_enabled ? module.capacity_manager.app_id : null
}

output "couch_auth_proxy_app_id" {
  description = "DigitalOcean app ID for the managed couch-auth-proxy app (null when disabled)"
  value       = module.couch_auth_proxy.app_id
}
