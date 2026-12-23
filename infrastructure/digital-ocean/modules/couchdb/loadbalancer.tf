locals {
  managed_certificate_name = var.couch_auth_proxy_enabled ? null : (var.certificate_name != "" ? data.digitalocean_certificate.existing[0].name : digitalocean_certificate.lb_certificate[0].name)
  forwarding_rules = var.couch_auth_proxy_enabled ? [
    {
      entry_port       = 80
      entry_protocol   = "http"
      certificate_name = null
    }
    ] : [
    {
      entry_port       = 443
      entry_protocol   = "https"
      certificate_name = local.managed_certificate_name
    }
  ]
}

data "digitalocean_certificate" "existing" {
  count = !var.couch_auth_proxy_enabled && var.certificate_name != "" ? 1 : 0
  name  = var.certificate_name
}

resource "digitalocean_certificate" "lb_certificate" {
  count   = !var.couch_auth_proxy_enabled && var.certificate_name == "" ? 1 : 0
  name    = "lb-certificate-${replace(var.deployment_domain, ".", "-")}"
  type    = "lets_encrypt"
  domains = [var.couch_domain]
}

resource "digitalocean_domain" "couchdb" {
  count = var.couch_auth_proxy_enabled ? 0 : 1
  name  = var.couch_domain

  lifecycle {
    # The legacy child zone remains during migration because the active
    # Let's Encrypt certificate is associated with it.
    ignore_changes = [ip_address]
  }
}

data "digitalocean_domain" "deployment" {
  name = var.deployment_domain
}

resource "digitalocean_record" "couchdb" {
  count  = var.couch_auth_proxy_enabled ? 0 : 1
  domain = digitalocean_domain.couchdb[0].name
  type   = "A"
  name   = "@"
  value  = digitalocean_loadbalancer.couchdb-lb.ip
  ttl    = 300
}

resource "digitalocean_loadbalancer" "couchdb-lb" {
  name     = "couchdb-lb-${replace(var.deployment_domain, ".", "-")}"
  region   = var.region
  vpc_uuid = var.vpc_uuid
  network  = var.couch_auth_proxy_enabled ? "INTERNAL" : "EXTERNAL"

  dynamic "forwarding_rule" {
    for_each = local.forwarding_rules
    content {
      entry_port       = forwarding_rule.value.entry_port
      entry_protocol   = forwarding_rule.value.entry_protocol
      target_port      = 5984
      target_protocol  = "http"
      certificate_name = forwarding_rule.value.certificate_name
    }
  }

  healthcheck {
    port                   = 5984
    path                   = "/"
    protocol               = "http"
    check_interval_seconds = 60
  }

  depends_on = [digitalocean_certificate.lb_certificate]

  droplet_ids = [digitalocean_droplet.couchdb.id]
}

resource "digitalocean_record" "couchdb_deployment_zone" {
  count  = var.couch_auth_proxy_enabled ? 0 : 1
  domain = data.digitalocean_domain.deployment.name
  type   = "A"
  name   = trimsuffix(var.couch_domain, ".${var.deployment_domain}")
  value  = digitalocean_loadbalancer.couchdb-lb.ip
  ttl    = 300
}

resource "digitalocean_record" "couchdb_internal" {
  count  = var.couch_auth_proxy_enabled ? 1 : 0
  domain = data.digitalocean_domain.deployment.name
  type   = "A"
  name   = trimsuffix(var.couch_internal_domain, ".${var.deployment_domain}")
  value  = digitalocean_loadbalancer.couchdb-lb.ip
  ttl    = 60
}

resource "digitalocean_record" "couchdb_droplet_internal" {
  count  = var.couch_auth_proxy_enabled ? 1 : 0
  domain = data.digitalocean_domain.deployment.name
  type   = "A"
  name   = trimsuffix(var.couch_droplet_internal_domain, ".${var.deployment_domain}")
  value  = digitalocean_droplet.couchdb.ipv4_address_private
  ttl    = 60
}
