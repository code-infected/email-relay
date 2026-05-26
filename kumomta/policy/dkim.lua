local kumo = require 'kumo'

local TENANTS = {}
local TENANTS_LOADED = false

local function load_tenants()
  if TENANTS_LOADED then return TENANTS end
  local ok, data = pcall(kumo.serde.json_load, '/etc/kumomta/tenants.json')
  if not ok then
    print('Failed to parse tenants.json')
    return {}
  end
  TENANTS = data.tenants or {}
  TENANTS_LOADED = true
  return TENANTS
end

local function sign_message(msg, tenant_id)
  local tenants = load_tenants()
  local tenant = tenants[tenant_id]
  if not tenant or not tenant.dkim then return end

  local signer = kumo.dkim.rsa_sha256_signer {
    domain = tenant.dkim.domain,
    selector = tenant.dkim.selector,
    key = '/etc/kumomta/dkim/' .. tenant.dkim.key_file,
  }
  msg:dkim_sign(signer)
end

return {
  sign_message = sign_message,
}
