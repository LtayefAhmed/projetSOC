datacenter  = "hadconnect"
client_addr = "0.0.0.0"
recursors   = ["127.0.0.11"]

ui_config {
  enabled = true
}

ports {
  dns = 8600
}

dns_config {
  service_ttl {
    "*" = "5s"
  }
  only_passing = true
}
