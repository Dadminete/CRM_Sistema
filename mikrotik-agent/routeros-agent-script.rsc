# RouterOS v7 script source. Configure CRM_URL, ROUTER_ID, and AGENT_TOKEN before installing.
# This script makes outbound HTTPS requests; it does not open RouterOS API ports.

:global crmAgentResults;
:global crmAgentRunning;

:if ([:typeof $crmAgentResults] = "nil") do={ :set crmAgentResults "[]"; }
:if ($crmAgentRunning = true) do={
  :log warning "CRM MikroTik agent: previous run is still active";
  :return;
}
:set crmAgentRunning true;

:local crmUrl "https://YOUR-CRM-DOMAIN";
:local routerId "vph";
:local agentToken "REPLACE_WITH_A_RANDOM_TOKEN_OF_AT_LEAST_32_CHARACTERS";
:local allowActions false;
:local endpoint ($crmUrl . "/api/mikrotik/agent/sync");
:local nextResults [:deserialize from=json value=$crmAgentResults];

:onerror fetchError in={
  :local snapshot {
    identity={name=[/system/identity/get name]};
    resource={
      uptime=[/system/resource/get uptime];
      version=[/system/resource/get version];
      "board-name"=[/system/resource/get board-name];
      "cpu-load"=[/system/resource/get cpu-load];
      "free-memory"=[/system/resource/get free-memory];
      "total-memory"=[/system/resource/get total-memory]
    };
    interfaces=[/interface/print as-value];
    leases=[/ip/dhcp-server/lease/print as-value];
    queues=[/queue/simple/print as-value];
    addressLists=[/ip/firewall/address-list/print as-value];
    firewallFilters=[/ip/firewall/filter/print as-value];
    arpEntries=[/ip/arp/print as-value]
  };
  :local requestBody [:serialize to=json value={routerId=$routerId;snapshot=$snapshot;results=$nextResults;allowActions=$allowActions}];
  :local fetchReply [/tool/fetch url=$endpoint http-method=post http-data=$requestBody http-header-field=("Authorization: Bearer " . $agentToken . ",Content-Type: application/json") output=user as-value check-certificate=yes];
  :local response [:deserialize from=json value=($fetchReply->"data")];
  :if (($response->"success") != true) do={ :error "CRM did not accept the synchronization"; }
  :set nextResults [:deserialize from=json value="[]"];

  :foreach job in=($response->"jobs") do={
    :local jobId ($job->"id");
    :local action ($job->"action");
    :local payload ($job->"payload");
    :local address ($payload->"address");
    :local subscriptionId ($payload->"suscripcionId");
    :local jobOk true;
    :local jobError "";

    :onerror operationError in={
      :if ($action = "speed") do={
        :local newLimit ($payload->"maxLimit");
        :local matched false;
        :foreach queueId in=[/queue/simple/find] do={
          :local targets [/queue/simple/get $queueId target];
          :foreach target in=[:toarray $targets] do={
            :if (($target = $address) || ($target = ($address . "/32"))) do={
              /queue/simple/set $queueId max-limit=$newLimit;
              :set matched true;
            }
          }
        }
        :if ($matched = false) do={ :error "No Simple Queue found for this client IP"; }
      } else={
        :if (($action = "cut") || ($action = "reactivate")) do={
          :if ([:len $subscriptionId] = 0) do={ :set subscriptionId "manual"; }
          :local cutComment ("CRM - corte por mora:" . $subscriptionId);
          :local cutIds [/ip/firewall/address-list/find where address=$address and list="Cortes" and comment=$cutComment];

          :if ($action = "cut") do={
            :local firewallRuleIds [/ip/firewall/filter/find where comment="CRM - bloqueo Cortes"];
            :if ([:len $firewallRuleIds] = 0) do={
              :error "Install and verify the CRM - bloqueo Cortes firewall rule before using cuts";
            }
            :if ([:len $cutIds] = 0) do={
              /ip/firewall/address-list/add address=$address list="Cortes" comment=$cutComment;
              :set cutIds [/ip/firewall/address-list/find where address=$address and list="Cortes" and comment=$cutComment];
            }
            :foreach cutId in=$cutIds do={ /ip/firewall/address-list/set $cutId disabled=no; }
            :foreach ruleId in=$firewallRuleIds do={ /ip/firewall/filter/set $ruleId disabled=no; }
          } else={
            :if ([:len $cutIds] = 0) do={ :error "CRM mora cut not found for this subscription"; }
            :foreach itemId in=[/ip/firewall/address-list/find where address=$address] do={
              :local itemList [/ip/firewall/address-list/get $itemId list];
              :local itemDisabled [/ip/firewall/address-list/get $itemId disabled];
              :if ((($itemList = "Cortes") || ($itemList = "Morosos")) && ($itemDisabled = false) && ([:find $cutIds $itemId] = nil)) do={
                :error "Another active cut exists for this address";
              }
            }
            :foreach cutId in=$cutIds do={ /ip/firewall/address-list/set $cutId disabled=yes; }
          }
        } else={
          :error "Unsupported CRM agent action";
        }
      }
    } do={
      :set jobOk false;
      :set jobError "$operationError";
    }

    :set nextResults ($nextResults, {jobId=$jobId;success=$jobOk;error=$jobError});
  }

  :set crmAgentResults [:serialize to=json value=$nextResults];
} do={
  :log error ("CRM MikroTik agent sync failed: " . $fetchError);
}

:set crmAgentRunning false;
