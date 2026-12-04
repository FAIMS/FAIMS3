output "app_id" {
  description = "Legacy standalone spatial-worker app ID"
  value       = var.enabled ? one(digitalocean_app.spatial_worker[*].id) : null
}
