output "app_id" {
  description = "DigitalOcean app ID for the couch-auth-proxy app"
  value       = var.enabled ? one(digitalocean_app.couch_auth_proxy[*].id) : null
}

output "public_url" {
  description = "Public live URL for the couch-auth-proxy app"
  value       = var.enabled ? one(digitalocean_app.couch_auth_proxy[*].live_url) : null
}
