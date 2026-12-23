import { json as codeMirrorJson, jsonParseLinter } from "@codemirror/lang-json";
import { linter, lintGutter } from "@codemirror/lint";
import { EditorView } from "@codemirror/view";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Autocomplete,
  Chip,
  MenuItem,
  Stack,
  TextField,
  Typography,
  useTheme,
} from "@mui/material";
import ReactCodeMirror from "@uiw/react-codemirror";
import {
  FCM_ANALYTICS_LABEL_REGEX,
  isMobilePushAction,
} from "isomorphic-lib/src/mobilePush";
import {
  ChannelType,
  CompletionStatus,
  MobilePushAction,
  MobilePushAndroidConfig,
  RenderMessageTemplateRequestContents,
  RenderMessageTemplateType,
  UserPropertyDefinitionType,
  WorkspaceMemberResource,
} from "isomorphic-lib/src/types";
import React, { useMemo } from "react";

import { useAppStorePick } from "../../lib/appStore";
import TemplateEditor, {
  DraftToPreview,
  getDisabledInputStyles,
  RenderEditorParams,
  TemplateEditorMode,
} from "../templateEditor";
import MobilePushPreviewBody from "./mobilePushPreview";

function fieldToReadable(field: string) {
  switch (field) {
    case "title":
      return "Title";
    case "body":
      return "Body";
    case "imageUrl":
      return "Image URL";
    case "drugCode":
      return "Drug Code";
    case "redirectUrl":
      return "Redirect URL";
    case "analyticsLabel":
      return "Analytics Label";
    case "data":
      return "Custom Data";
    case "android.collapseKey":
      return "Android Collapse Key";
    default:
      return null;
  }
}

// Only flat string fields can be previewed: RenderMessageTemplateRequestContents
// is a flat Record<string, Content>. The remaining fields are literals that are
// never liquid-rendered, so nothing is lost.
const draftToPreview: DraftToPreview = (definition) => {
  if (definition.type !== ChannelType.MobilePush) {
    throw new Error("Invalid channel type");
  }
  const contents: RenderMessageTemplateRequestContents = {
    title: {
      type: RenderMessageTemplateType.PlainText,
      value: definition.title ?? "",
    },
    body: {
      type: RenderMessageTemplateType.PlainText,
      value: definition.body ?? "",
    },
  };
  if (definition.imageUrl) {
    contents.imageUrl = {
      type: RenderMessageTemplateType.PlainText,
      value: definition.imageUrl,
    };
  }
  // Rendered only to surface their liquid errors; the preview does not show them.
  if (definition.drugCode) {
    contents.drugCode = {
      type: RenderMessageTemplateType.PlainText,
      value: definition.drugCode,
    };
  }
  if (definition.redirectUrl) {
    contents.redirectUrl = {
      type: RenderMessageTemplateType.PlainText,
      value: definition.redirectUrl,
    };
  }
  if (definition.analyticsLabel) {
    contents.analyticsLabel = {
      type: RenderMessageTemplateType.PlainText,
      value: definition.analyticsLabel,
    };
  }
  return contents;
};

type SetDraft = RenderEditorParams["setDraft"];

function patchAndroid(
  setDraft: SetDraft,
  patch: Partial<MobilePushAndroidConfig>,
) {
  setDraft((defn) => {
    if (defn.type !== ChannelType.MobilePush) {
      return defn;
    }
    defn.android = { ...(defn.android ?? {}), ...patch };
    return defn;
  });
}

const ANDROID_PRIORITIES = ["normal", "high"] as const;

const ACTION_LABELS: Record<MobilePushAction, string> = {
  [MobilePushAction.Home]: "Home",
  [MobilePushAction.Cart]: "Cart",
  [MobilePushAction.UploadPrescriptions]: "Upload Prescriptions",
  [MobilePushAction.MyPrescriptions]: "My Prescriptions",
  [MobilePushAction.ProductPage]: "Product Page",
  [MobilePushAction.Referral]: "Referral",
  [MobilePushAction.Category]: "Category",
  [MobilePushAction.External]: "External Redirect",
};

// Narrow a Select's string value back to the union. `find` yields undefined for
// the empty "Default" option, which is exactly what should be stored.
function parseAndroidPriority(
  value: string,
): MobilePushAndroidConfig["priority"] {
  return ANDROID_PRIORITIES.find((p) => p === value);
}

function countSet(obj: object | undefined): number {
  if (!obj) {
    return 0;
  }
  return Object.values(obj).filter(
    (v) => v !== undefined && v !== "" && v !== false,
  ).length;
}

function AdvancedSection({
  label,
  count,
  children,
}: React.PropsWithChildren<{ label: string; count: number }>) {
  return (
    <Accordion
      disableGutters
      elevation={0}
      square
      sx={{ "&:before": { display: "none" } }}
    >
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Stack direction="row" spacing={1} alignItems="center">
          <Typography variant="subtitle2">{label}</Typography>
          {count > 0 && <Chip size="small" label={`${count} set`} />}
        </Stack>
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={2}>{children}</Stack>
      </AccordionDetails>
    </Accordion>
  );
}

export default function MobilePushEditor({
  templateId,
  hideTitle,
  hidePublisher,
  disabled,
  member,
  mode,
  defaultIsUserPropertiesMinimised,
  hideUserPropertiesPanel,
  hideEditor,
}: {
  templateId: string;
  hideTitle?: boolean;
  hidePublisher?: boolean;
  disabled?: boolean;
  member?: WorkspaceMemberResource;
  mode?: TemplateEditorMode;
  defaultIsUserPropertiesMinimised?: boolean;
  hideUserPropertiesPanel?: boolean;
  hideEditor?: boolean;
}) {
  const theme = useTheme();
  const { userProperties } = useAppStorePick(["userProperties"]);

  // Device tokens normally live in a PerformedMany property over
  // DeviceRegistered events, but a single-device Trait works too -- so group
  // rather than filter.
  const identifierOptions = useMemo(() => {
    if (userProperties.type !== CompletionStatus.Successful) {
      return [];
    }
    return userProperties.value
      .map((up) => ({
        name: up.name,
        group:
          up.definition.type === UserPropertyDefinitionType.PerformedMany
            ? "Device token properties"
            : "Other user properties",
      }))
      .sort((a, b) => a.group.localeCompare(b.group));
  }, [userProperties]);

  return (
    <TemplateEditor
      templateId={templateId}
      channel={ChannelType.MobilePush}
      member={member}
      disabled={disabled}
      hideTitle={hideTitle}
      hidePublisher={hidePublisher}
      renderEditorHeader={({ draft, setDraft }) => {
        if (draft.type !== ChannelType.MobilePush) {
          return null;
        }
        return (
          <Autocomplete
            disabled={disabled}
            options={identifierOptions}
            groupBy={(option) => option.group}
            getOptionLabel={(option) => option.name}
            isOptionEqualToValue={(option, value) => option.name === value.name}
            value={
              identifierOptions.find((o) => o.name === draft.identifierKey) ??
              null
            }
            autoComplete
            renderInput={(params) => (
              <TextField
                {...params}
                variant="filled"
                label="Device Token Property"
                InputProps={{
                  ...params.InputProps,
                  sx: {
                    fontSize: ".75rem",
                    borderTopRightRadius: 0,
                  },
                }}
              />
            )}
            onChange={(_, value) => {
              setDraft((defn) => {
                if (defn.type !== ChannelType.MobilePush) {
                  return defn;
                }
                defn.identifierKey = value?.name;
                return defn;
              });
            }}
          />
        );
      }}
      renderEditorBody={({ draft, setDraft }) => {
        if (draft.type !== ChannelType.MobilePush) {
          return null;
        }
        return (
          <Stack spacing={2} sx={{ p: 2 }}>
            <TextField
              label="Title"
              fullWidth
              disabled={disabled}
              value={draft.title ?? ""}
              onChange={(e) => {
                setDraft((defn) => {
                  if (defn.type !== ChannelType.MobilePush) {
                    return defn;
                  }
                  defn.title = e.target.value;
                  return defn;
                });
              }}
            />
            <TextField
              label="Body"
              fullWidth
              multiline
              rows={4}
              disabled={disabled}
              value={draft.body ?? ""}
              onChange={(e) => {
                setDraft((defn) => {
                  if (defn.type !== ChannelType.MobilePush) {
                    return defn;
                  }
                  defn.body = e.target.value;
                  return defn;
                });
              }}
            />
            <TextField
              label="Image URL"
              fullWidth
              disabled={disabled}
              value={draft.imageUrl ?? ""}
              onChange={(e) => {
                setDraft((defn) => {
                  if (defn.type !== ChannelType.MobilePush) {
                    return defn;
                  }
                  defn.imageUrl = e.target.value;
                  return defn;
                });
              }}
            />
            <TextField
              select
              label="On Tap"
              fullWidth
              disabled={disabled}
              value={draft.action ?? MobilePushAction.Home}
              onChange={(e) => {
                const action = isMobilePushAction(e.target.value)
                  ? e.target.value
                  : undefined;
                setDraft((defn) => {
                  if (defn.type !== ChannelType.MobilePush) {
                    return defn;
                  }
                  defn.action = action;
                  if (action !== MobilePushAction.ProductPage) {
                    defn.drugCode = undefined;
                  }
                  if (action !== MobilePushAction.External) {
                    defn.redirectUrl = undefined;
                  }
                  return defn;
                });
              }}
            >
              {Object.values(MobilePushAction).map((action) => (
                <MenuItem key={action} value={action}>
                  {ACTION_LABELS[action]}
                </MenuItem>
              ))}
            </TextField>
            {draft.action === MobilePushAction.ProductPage && (
              <TextField
                label="Drug Code"
                fullWidth
                required
                disabled={disabled}
                error={!draft.drugCode}
                value={draft.drugCode ?? ""}
                onChange={(e) => {
                  setDraft((defn) => {
                    if (defn.type !== ChannelType.MobilePush) {
                      return defn;
                    }
                    defn.drugCode = e.target.value;
                    return defn;
                  });
                }}
              />
            )}
            {draft.action === MobilePushAction.External && (
              <TextField
                label="Redirect URL"
                fullWidth
                required
                disabled={disabled}
                error={!draft.redirectUrl}
                value={draft.redirectUrl ?? ""}
                onChange={(e) => {
                  setDraft((defn) => {
                    if (defn.type !== ChannelType.MobilePush) {
                      return defn;
                    }
                    defn.redirectUrl = e.target.value;
                    return defn;
                  });
                }}
              />
            )}
            <TextField
              label="Analytics Label"
              fullWidth
              disabled={disabled}
              error={
                !!draft.analyticsLabel &&
                !FCM_ANALYTICS_LABEL_REGEX.test(draft.analyticsLabel)
              }
              helperText="Groups this push in Firebase's delivery reports. Letters, digits and - _ . ~ % only, up to 50. Leave empty to use the template name."
              value={draft.analyticsLabel ?? ""}
              onChange={(e) => {
                setDraft((defn) => {
                  if (defn.type !== ChannelType.MobilePush) {
                    return defn;
                  }
                  defn.analyticsLabel = e.target.value;
                  return defn;
                });
              }}
            />

            <AdvancedSection label="Android" count={countSet(draft.android)}>
              <TextField
                select
                label="Priority"
                fullWidth
                disabled={disabled}
                value={draft.android?.priority ?? ""}
                onChange={(e) =>
                  patchAndroid(setDraft, {
                    priority: parseAndroidPriority(e.target.value),
                  })
                }
              >
                <MenuItem value="">Default</MenuItem>
                <MenuItem value="normal">Normal</MenuItem>
                <MenuItem value="high">High</MenuItem>
              </TextField>
              <TextField
                label="Time to live (seconds)"
                type="number"
                fullWidth
                disabled={disabled}
                value={draft.android?.ttlSeconds ?? ""}
                onChange={(e) =>
                  patchAndroid(setDraft, {
                    ttlSeconds:
                      e.target.value === ""
                        ? undefined
                        : Number(e.target.value),
                  })
                }
              />
              <TextField
                label="Collapse Key"
                fullWidth
                disabled={disabled}
                value={draft.android?.collapseKey ?? ""}
                onChange={(e) =>
                  patchAndroid(setDraft, { collapseKey: e.target.value })
                }
              />
            </AdvancedSection>

            <AdvancedSection
              label="Custom Data (JSON)"
              count={draft.data ? 1 : 0}
            >
              <Typography variant="caption" color="text.secondary">
                Extra keys for the app, merged into the push. Every value must
                be a string. title, body, imageURL, customAction, params2 and
                redirectParams come from the fields above, and dfMessageId is
                the message id.
              </Typography>
              <ReactCodeMirror
                value={draft.data ?? ""}
                onChange={(value) => {
                  setDraft((defn) => {
                    if (defn.type !== ChannelType.MobilePush) {
                      return defn;
                    }
                    defn.data = value;
                    return defn;
                  });
                }}
                readOnly={disabled}
                extensions={[
                  codeMirrorJson(),
                  linter(jsonParseLinter()),
                  EditorView.theme({
                    "&": {
                      fontFamily: theme.typography.fontFamily,
                    },
                  }),
                  EditorView.lineWrapping,
                  lintGutter(),
                ]}
              />
            </AdvancedSection>
          </Stack>
        );
      }}
      renderPreviewHeader={({ draft }) => {
        if (draft.type !== ChannelType.MobilePush) {
          return null;
        }
        const disabledStyles = getDisabledInputStyles(theme);
        return (
          <TextField
            label="Device Token Property"
            variant="filled"
            disabled
            InputProps={{
              sx: {
                fontSize: ".75rem",
                borderTopLeftRadius: 0,
              },
            }}
            sx={disabledStyles}
            value={draft.identifierKey ?? ""}
          />
        );
      }}
      renderPreviewBody={({ rendered }) => (
        <MobilePushPreviewBody
          title={rendered.title}
          body={rendered.body}
          imageUrl={rendered.imageUrl}
        />
      )}
      draftToPreview={draftToPreview}
      fieldToReadable={fieldToReadable}
      mode={mode}
      defaultIsUserPropertiesMinimised={defaultIsUserPropertiesMinimised}
      hideUserPropertiesPanel={hideUserPropertiesPanel}
      hideEditor={hideEditor}
    />
  );
}
