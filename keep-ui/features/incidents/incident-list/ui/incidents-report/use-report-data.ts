import { useApi } from "@/shared/lib/hooks/useApi";
import { IncidentData } from "./models";
import { useEffect, useState } from "react";

export const getReportUrl = (filterCel: string) => {
  if (!filterCel) {
    return "/incidents/report";
  }

  // CEL joins conditions with "&&", so it has to be encoded. Otherwise the
  // server treats everything after the first "&" as separate parameters.
  return `/incidents/report?${new URLSearchParams({ cel: filterCel })}`;
};

export const useReportData = (filterCel: string) => {
  const api = useApi();
  const [data, setData] = useState<IncidentData | null>();

  const requestUrl = getReportUrl(filterCel);

  useEffect(() => {
    if (api.isReady()) {
      setData(null);
      api.get(requestUrl).then((data) => setData(data));
    }
  }, [api, api.isReady(), requestUrl]);

  return {
    data,
    isLoading: !data,
  };
};
