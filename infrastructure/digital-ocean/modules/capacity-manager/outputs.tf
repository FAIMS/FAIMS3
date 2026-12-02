output "app_id" {
  description = "DigitalOcean app ID for the capacity-manager app"
  value       = var.enabled ? one(digitalocean_app.capacity_manager[*].id) : null
}
