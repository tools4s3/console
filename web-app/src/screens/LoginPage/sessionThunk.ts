// This file is part of MinIO Console Server
// Copyright (c) 2023 MinIO, Inc.
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <http://www.gnu.org/licenses/>.

import { createAsyncThunk } from "@reduxjs/toolkit";
import { setErrorSnackMessage } from "../../systemSlice";
import { api } from "api";
import { errorToHandler } from "api/errors";
import {
  saveSessionResponse,
  setSessionLoadingState,
} from "../Console/consoleSlice";
import { SessionCallStates } from "../Console/consoleSlice.types";

import {
  globalSetDistributedSetup,
  setAnonymousMode,
  setOverrideStyles,
  userLogged,
} from "../../../src/systemSlice";
import { getOverrideColorVariants } from "../../utils/stylesUtils";
import { safeDecodeURIComponent } from "../../common/utils";
import { AppState } from "../../store";

export const fetchSession = createAsyncThunk(
  "session/fetchSession",
  async (_, { getState, dispatch, rejectWithValue }) => {
    const state = getState() as AppState;
    const pathnameParts = state.system.locationPath.split("/");
    const screen = pathnameParts.length > 2 ? pathnameParts[1] : "";

    return api.session
      .sessionCheck()
      .then((res) => {
        dispatch(userLogged(true));
        dispatch(saveSessionResponse(res.data));
        dispatch(globalSetDistributedSetup(res.data.distributedMode || false));

        if (res.data.customStyles && res.data.customStyles !== "") {
          const overrideColorVariants = getOverrideColorVariants(
            res.data.customStyles,
          );

          if (overrideColorVariants !== false) {
            dispatch(setOverrideStyles(overrideColorVariants));
          }
        }
      })
      .catch(async (res) => {
        if (screen === "browser") {
          const bucket = pathnameParts.length >= 3 ? pathnameParts[2] : "";
          // no bucket, no business
          if (bucket === "") {
            return;
          }
          // anonymous policies may only allow listing a given prefix (s3:prefix condition),
          // so probe the same folder the object browser will list instead of the bucket root.
          // Mirrors BrowserHandler: a path without a trailing "/" is an object, so its
          // parent folder is listed.
          const internalPaths =
            pathnameParts.length > 3
              ? safeDecodeURIComponent(pathnameParts.slice(3).join("/"))
              : "";
          let prefix = internalPaths;
          if (!internalPaths.endsWith("/") && internalPaths !== "") {
            prefix = `${internalPaths.split("/").slice(0, -1).join("/")}/`;
          }
          if (prefix === "/") {
            prefix = "";
          }
          const anonymousList = (listPrefix: string) =>
            api.buckets.listObjects(
              bucket,
              listPrefix !== ""
                ? { prefix: listPrefix, limit: 1 }
                : { limit: 1 },
              { headers: { "X-Anonymous": "1" } },
            );
          // before marking the session as done, let's check if the bucket is publicly accessible (anonymous)
          anonymousList(prefix)
            .then(() => {
              dispatch(setAnonymousMode());
              return true;
            })
            .catch(async (res) => {
              // The policy may allow listing the path itself as a folder but not its
              // parent (e.g. "anon/prefix/" but not "anon/"). If it holds objects, reload
              // with a trailing "/" so the object browser lists it as a folder.
              if (internalPaths !== "" && !internalPaths.endsWith("/")) {
                const isFolder = await anonymousList(`${internalPaths}/`).then(
                  (folderRes) => (folderRes.data.total || 0) > 0,
                  () => false,
                );
                if (isFolder) {
                  const { pathname, search, hash } = window.location;
                  window.location.replace(`${pathname}/${search}${hash}`);
                  // keep the session loading until the page reloads
                  return false;
                }
              }
              dispatch(setErrorSnackMessage(errorToHandler(res.error)));
              return true;
            })
            .then((done) => {
              // TODO: we probably need a thunk for this api since setting the state here is hacky,
              // we can use a state to let the ProtectedRoutes know when to render the elements
              if (done) {
                dispatch(setSessionLoadingState(SessionCallStates.Done));
              }
            });
        } else {
          dispatch(setSessionLoadingState(SessionCallStates.Done));
          dispatch(setErrorSnackMessage(errorToHandler(res.error)));
        }
        return rejectWithValue(res.error);
      });
  },
);
