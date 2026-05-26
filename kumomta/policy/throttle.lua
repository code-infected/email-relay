local kumo = require 'kumo'

local DEFAULT_LIMITS = {
  max_concurrent_connections = 5,
  max_messages_per_minute = 100,
}

local function get_limits_for_isp(isp, category)
  return DEFAULT_LIMITS
end

local function apply_limits(msg, tenant_id)
end

local function record_deferral(tenant_id, domain)
end

return {
  get_limits_for_isp = get_limits_for_isp,
  apply_limits = apply_limits,
  record_deferral = record_deferral,
}
