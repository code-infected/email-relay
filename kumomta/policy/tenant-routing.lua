local kumo = require 'kumo'
local TENANTS = {}
local TENANTS_LOADED = false

local function load_tenants()
  if TENANTS_LOADED then return TENANTS end
  local ok, data = pcall(kumo.serde.json_load, '/etc/kumomta/tenants.json')
  if not ok then
    print('Failed to parse tenants.json: ' .. tostring(data))
    return {}
  end
  TENANTS = data.tenants or {}
  TENANTS_LOADED = true
  return TENANTS
end

local function extract_recipient_domain(msg)
  local to = msg:get_first_named_header_value('To')
  if not to then return nil end
  local domain = to:match '@([^>%s]+)'
  if not domain then return nil end
  return domain:lower()
end

local ISP_MAP = {
  ['gmail.com'] = 'gmail',
  ['googlemail.com'] = 'gmail',
  ['yahoo.com'] = 'yahoo',
  ['yahoo.co.uk'] = 'yahoo',
  ['yahoo.co.in'] = 'yahoo',
  ['outlook.com'] = 'outlook',
  ['hotmail.com'] = 'outlook',
  ['live.com'] = 'outlook',
  ['msn.com'] = 'outlook',
}

local function isp_category(domain)
  return ISP_MAP[domain] or 'other'
end

local function route_message(msg, tenant_id, category)
  local tenants = load_tenants()
  local tenant_config = tenants[tenant_id]
  if not tenant_config then
    print('Unknown tenant: ' .. tostring(tenant_id))
    msg:set_meta('reject', true)
    return
  end
  local recipient_domain = extract_recipient_domain(msg)
  local isp = isp_category(recipient_domain)
  local queue_name = string.format('%s_%s_%s', tenant_id, category, isp)
  msg:set_meta('queue', queue_name)
  print(string.format('Route tenant=%s category=%s domain=%s isp=%s queue=%s', tenant_id, category, recipient_domain or 'unknown', isp, queue_name))
end

local function parse_queue_name(queue_name)
  local parts = {}
  for part in string.gmatch(queue_name, '[^_]+') do
    table.insert(parts, part)
  end
  if #parts >= 3 then
    local tenant_id = parts[1] .. '_' .. parts[2]
    local category = parts[3]
    local isp = parts[4]
    return tenant_id, category, isp
  end
  return nil, nil, nil
end

return {
  route_message = route_message,
  parse_queue_name = parse_queue_name,
}
