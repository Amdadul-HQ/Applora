"use client";

import useSWR from "swr";
import { fetcher } from "./api";
import type { Me, Meta } from "./types";

export const useMe = () => useSWR<Me>("/me", fetcher, { shouldRetryOnError: false });
export const useMeta = () => useSWR<Meta>("/meta", fetcher, { revalidateOnFocus: false });
