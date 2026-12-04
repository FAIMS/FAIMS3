output "app_id" {
  description = "DigitalOcean app ID for the spatial worker app"
  value       = var.enabled ? one(digitalocean_app.spatial_worker[*].id) : null
}

output "worker_name" {
  description = "DigitalOcean worker component name"
  value       = var.worker_name
}
