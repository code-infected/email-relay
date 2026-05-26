package.path = package.path .. ';/etc/kumomta/?.lua'
local kumo = require 'kumo'
local tenant_routing = require 'policy.tenant-routing'
local dkim_signing = require 'policy.dkim'
local throttle = require 'policy.throttle'
local log_hooks = require 'policy-extras.log_hooks'

local WEBHOOK_URL = os.getenv('KUMOMTA_WEBHOOK_URL')
  or 'http://webhook-consumer:3001/webhook'

log_hooks:new_json {
  name = 'webhook',
  url = WEBHOOK_URL,
}

kumo.on('init', function()
  kumo.define_spool {
    name = 'data',
    path = '/var/spool/kumomta/data',
    kind = 'RocksDB',
  }

  kumo.define_spool {
    name = 'meta',
    path = '/var/spool/kumomta/meta',
    kind = 'RocksDB',
  }

  kumo.start_http_listener {
    listen = '0.0.0.0:8000',
    trusted_hosts = { '0.0.0.0/0' },
  }

  kumo.start_esmtp_listener {
    listen = '0.0.0.0:25',
    relay_hosts = { '0.0.0.0/0' },
  }
end)

kumo.on('get_queue_config', function(domain, tenant, campaign, routing_domain)
  if tenant == 'log_hook' or domain == 'webhook' then
    return nil -- Let log_hooks handle it
  end

  local queue_name = routing_domain or domain
  local tenant_id, category, isp = tenant_routing.parse_queue_name(queue_name)
  
  local config = {
    protocol = {
      smtp = {
        mx_list = { 'mailpit:1025' },
      },
    },
    retry_interval = '1m',
  }
  
  if isp then
    local limits = throttle.get_limits_for_isp(isp, category)
    config.max_message_rate = string.format('%d/min', limits.max_messages_per_minute)
  end
  
  return kumo.make_queue_config(config)
end)

kumo.on('smtp_server_message_received', function(msg)
  local tenant_id = msg:get_first_named_header_value('X-Tenant-ID')
  local category = msg:get_first_named_header_value('X-Category') or 'transactional'

  if tenant_id then
    msg:set_meta('tenant_id', tenant_id)
    msg:set_meta('category', category)
    local msg_id = msg:get_first_named_header_value('Message-ID')
    if msg_id then
      msg:set_meta('message_id', msg_id)
    end
    dkim_signing.sign_message(msg, tenant_id)
    tenant_routing.route_message(msg, tenant_id, category)
  end
end)

kumo.on('message_queued', function(msg, details)
  print(string.format('Queued tenant=%s queue=%s', msg:get_meta('tenant_id') or 'unknown', details.queue_name or 'default'))
end)

kumo.on('delivery_delivered', function(msg, details)
  local tenant_id = msg:get_meta('tenant_id') or 'unknown'
  print(string.format('Delivered tenant=%s domain=%s', tenant_id, details.domain or 'unknown'))
  enqueue_webhook('Delivery', msg, details)
end)

kumo.on('delivery_failed', function(msg, details)
  local tenant_id = msg:get_meta('tenant_id') or 'unknown'
  print(string.format('Failed tenant=%s domain=%s code=%s reason=%s', tenant_id, details.domain or 'unknown', details.code or 'N/A', details.reason or 'unspecified'))
  enqueue_webhook('Bounce', msg, details)
end)

kumo.on('delivery_delayed', function(msg, details)
  local tenant_id = msg:get_meta('tenant_id') or 'unknown'
  print(string.format('Delayed tenant=%s domain=%s reason=%s', tenant_id, details.domain or 'unknown', details.reason or 'unspecified'))
  throttle.record_deferral(tenant_id, details.domain or 'unknown')
  enqueue_webhook('Deferred', msg, details)
end)
