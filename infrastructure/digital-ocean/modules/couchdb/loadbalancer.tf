locals {
  managed_certificate_name = var.certificate_name != "" ? data.digitalocean_certificate.existing[0].name : digitalocean_certificate.lb_certificate[0].name
}

data "digitalocean_certificate" "existing" {
  count = var.certificate_name != "" ? 1 : 0
  name  = var.certificate_name
}

resource "digitalocean_certificate" "lb_certificate" {
  count   = var.certificate_name == "" ? 1 : 0
  name    = "lb-certificate-${replace(var.deployment_domain, ".", "-")}"
  type    = "lets_encrypt"
  domains = [var.couch_domain]

  depends_on = [digitalocean_domain.couchdb]
}

resource "digitalocean_domain" "couchdb" {
  name = var.couch_domain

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
  domain = digitalocean_domain.couchdb.name
  type   = "A"
  name   = "@"
  value  = digitalocean_loadbalancer.couchdb-lb.ip
  ttl    = 300
}

resource "digitalocean_loadbalancer" "couchdb-lb" {
  name   = "couchdb-lb-${replace(var.deployment_domain, ".", "-")}"
  region = var.region

  forwarding_rule {
    entry_port     = 443
    entry_protocol = "https"

    target_port      = 5984
    target_protocol  = "http"
    certificate_name = local.managed_certificate_name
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
  domain = data.digitalocean_domain.deployment.name
  type   = "A"
  name   = trimsuffix(var.couch_domain, ".${var.deployment_domain}")
  value  = digitalocean_loadbalancer.couchdb-lb.ip
  ttl    = 300
}
