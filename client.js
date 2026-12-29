// Browser half of psa-lit-extractor: a performance + formulation scope picker card on the plugin
// detail page plus a sidebar-foot quick entry that opens the same picker in a panel.
// Hand-written in DSH's lazy-CJS client protocol: no build step and no imports from DSH
// client packages; only React from the host is required.
window.__ModuleLoader__.load({
  id: '@local/psa-lit-extractor',
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;
    var ROUTE = '/psa-lit-extractor/metrics';
    var C = {
      primary: 'var(--dsw-alias-label-primary, inherit)',
      secondary: 'var(--dsw-alias-label-secondary, rgba(127,127,127,0.92))',
      tertiary: 'var(--dsw-alias-label-tertiary, rgba(127,127,127,0.76))',
      border: 'var(--dsw-alias-border-l2, rgba(127,127,127,0.28))',
      layer2: 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.06))',
      layer3: 'var(--dsw-alias-bg-layer-3, rgba(127,127,127,0.10))',
      accent: '#2563eb',
      ok: '#0f766e',
      danger: '#b91c1c',
    };
    var FONT_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

    function sameSet(a, b) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
      var as = a.slice().sort();
      var bs = b.slice().sort();
      for (var i = 0; i < as.length; i++) if (as[i] !== bs[i]) return false;
      return true;
    }

    function errorMessage(err) {
      return String(err && err.message ? err.message : err);
    }

    function readJsonResponse(res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok) {
          var message = body && body.error ? body.error : 'HTTP ' + res.status;
          throw new Error(message);
        }
        return body;
      });
    }

    function makeCard(React, options) {
      var h = React.createElement;
      var useState = React.useState;
      var useEffect = React.useEffect;
      var compact = !!(options && options.compact);

      function ghostButton(label, disabled, onClick) {
        return h('button', {
          type: 'button',
          disabled: disabled,
          onClick: onClick,
          style: {
            appearance: 'none', border: 0, background: 'transparent', padding: '5px 8px',
            borderRadius: 7, font: 'inherit', fontSize: 12, fontWeight: 550,
            color: disabled ? C.tertiary : C.secondary,
            opacity: disabled ? 0.55 : 1, cursor: disabled ? 'not-allowed' : 'pointer',
            whiteSpace: 'nowrap',
          },
        }, label);
      }

      function primaryButton(label, disabled, onClick) {
        return h('button', {
          type: 'button',
          disabled: disabled,
          onClick: onClick,
          style: {
            appearance: 'none', border: '1px solid ' + (disabled ? C.border : 'transparent'),
            borderRadius: 8, padding: '7px 16px', minWidth: 96, font: 'inherit',
            fontSize: 12.5, fontWeight: 600, lineHeight: 1.5, whiteSpace: 'nowrap',
            background: disabled ? C.layer3 : C.accent,
            color: disabled ? C.tertiary : '#ffffff',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled && !label.includes('保存中') ? 0.75 : 1,
          },
        }, label);
      }

      return function MetricsCard(props) {
        var payloadState = useState(null);
        var payload = payloadState[0], setPayload = payloadState[1];
        var baseState = useState([]);
        var base = baseState[0], setBase = baseState[1];
        var draftState = useState([]);
        var draft = draftState[0], setDraft = draftState[1];
        var loadingState = useState(true);
        var loading = loadingState[0], setLoading = loadingState[1];
        var errorState = useState('');
        var error = errorState[0], setError = errorState[1];
        var noteState = useState(null);
        var note = noteState[0], setNote = noteState[1];
        var savingState = useState(false);
        var saving = savingState[0], setSaving = savingState[1];
        var reloadState = useState(0);
        var reload = reloadState[0], setReload = reloadState[1];
        var aspectsPayloadState = useState(null);
        var aspectsPayload = aspectsPayloadState[0], setAspectsPayload = aspectsPayloadState[1];
        var aspectsBaseState = useState([]);
        var aspectsBase = aspectsBaseState[0], setAspectsBase = aspectsBaseState[1];
        var aspectsDraftState = useState([]);
        var aspectsDraft = aspectsDraftState[0], setAspectsDraft = aspectsDraftState[1];
        var reviewBaseState = useState(true);
        var reviewBase = reviewBaseState[0], setReviewBase = reviewBaseState[1];
        var reviewDraftState = useState(true);
        var reviewDraft = reviewDraftState[0], setReviewDraft = reviewDraftState[1];

        useEffect(function () {
          var alive = true;
          setLoading(true);
          setError('');
          fetch(ROUTE, { method: 'GET', headers: { accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' })
            .then(readJsonResponse)
            .then(function (body) {
              if (!alive) return;
              var fa = body && body.formulationAspects;
              if (!body || !Array.isArray(body.catalog) || !Array.isArray(body.all) || !Array.isArray(body.enabled)
                || !fa || !Array.isArray(fa.catalog) || !Array.isArray(fa.all) || !Array.isArray(fa.enabled)) {
                throw new Error('服务返回的数据格式不正确');
              }
              setPayload(body);
              setBase(body.enabled.slice());
              setDraft(body.enabled.slice());
              setAspectsPayload(fa);
              setAspectsBase(fa.enabled.slice());
              setAspectsDraft(fa.enabled.slice());
              var reviewOn = !body.review || body.review.enabled !== false;
              setReviewBase(reviewOn);
              setReviewDraft(reviewOn);
              setLoading(false);
              if (onSummary) onSummary(body);
            })
            .catch(function (err) {
              if (!alive) return;
              setError(errorMessage(err));
              setLoading(false);
            });
          return function () { alive = false; };
        }, [reload]);

        var catalog = payload && Array.isArray(payload.catalog) ? payload.catalog : [];
        var allNames = payload && Array.isArray(payload.all) ? payload.all : [];
        var aspectsCatalog = aspectsPayload && Array.isArray(aspectsPayload.catalog) ? aspectsPayload.catalog : [];
        var allAspectNames = aspectsPayload && Array.isArray(aspectsPayload.all) ? aspectsPayload.all : [];
        var version = payload && payload.pluginVersion ? payload.pluginVersion : '';
        var reviewLabel = payload && payload.review && payload.review.label ? payload.review.label : '抽取后自动复核';
        var reviewDescription = payload && payload.review && payload.review.description ? payload.review.description : '开启后每次新抽取完成会自动写入本地证据库并复核原文锚点；关闭只跳过自动复核，不改变抽取内容或导出，仍可手动使用 psa_evidence。';
        var dirty = !!payload && !!aspectsPayload && (!sameSet(base, draft) || !sameSet(aspectsBase, aspectsDraft) || reviewDraft !== reviewBase);
        var canSave = dirty && draft.length > 0 && !saving;
        var onSummary = props && typeof props.onSummary === 'function' ? props.onSummary : null;

        function clearNote() { setNote(null); }

        function toggle(name) {
          if (saving) return;
          clearNote();
          setDraft(function (prev) {
            var i = prev.indexOf(name);
            if (i >= 0) {
              var next = prev.slice();
              next.splice(i, 1);
              return next;
            }
            return prev.concat([name]);
          });
        }

        function toggleGroup(group) {
          if (saving) return;
          clearNote();
          var names = group.items.map(function (item) { return item.name; });
          var allOn = names.every(function (name) { return draft.indexOf(name) >= 0; });
          setDraft(function (prev) {
            if (allOn) return prev.filter(function (name) { return names.indexOf(name) < 0; });
            var next = prev.slice();
            names.forEach(function (name) { if (next.indexOf(name) < 0) next.push(name); });
            return next;
          });
        }

        function toggleAspect(name) {
          if (saving) return;
          clearNote();
          setAspectsDraft(function (prev) {
            var i = prev.indexOf(name);
            if (i >= 0) {
              var next = prev.slice();
              next.splice(i, 1);
              return next;
            }
            return prev.concat([name]);
          });
        }

        function toggleAspectGroup(group) {
          if (saving) return;
          clearNote();
          var names = group.items.map(function (item) { return item.name; });
          var allOn = names.every(function (name) { return aspectsDraft.indexOf(name) >= 0; });
          setAspectsDraft(function (prev) {
            if (allOn) return prev.filter(function (name) { return names.indexOf(name) < 0; });
            var next = prev.slice();
            names.forEach(function (name) { if (next.indexOf(name) < 0) next.push(name); });
            return next;
          });
        }

        function selectAll(on) {
          if (saving) return;
          clearNote();
          setDraft(on ? allNames.slice() : []);
          setAspectsDraft(on ? allAspectNames.slice() : []);
        }

        function toggleReview() {
          if (saving) return;
          clearNote();
          setReviewDraft(function (prev) { return !prev; });
        }

        function restoreSaved() {
          if (saving) return;
          clearNote();
          setDraft(base.slice());
          setAspectsDraft(aspectsBase.slice());
          setReviewDraft(reviewBase);
        }

        function save() {
          if (!canSave) return;
          var sent = draft.slice();
          var sentAspects = aspectsDraft.slice();
          var sentReview = reviewDraft;
          setSaving(true);
          clearNote();
          fetch(ROUTE, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ enabledMetrics: sent, enabledFormulationAspects: sentAspects, reviewEnabled: sentReview }),
          })
            .then(readJsonResponse)
            .then(function (body) {
              var nextAspects = body && body.formulationAspects;
              var nextReview = body && body.review;
              if (!body || !Array.isArray(body.enabled) || !nextAspects || !Array.isArray(nextAspects.catalog)
                || !Array.isArray(nextAspects.all) || !Array.isArray(nextAspects.enabled)
                || !nextReview || typeof nextReview.enabled !== 'boolean') {
                throw new Error('服务返回的数据格式不正确');
              }
              setPayload(function (prev) { return Object.assign({}, prev || {}, body); });
              setBase(body.enabled.slice());
              setDraft(body.enabled.slice());
              setAspectsPayload(nextAspects);
              setAspectsBase(nextAspects.enabled.slice());
              setAspectsDraft(nextAspects.enabled.slice());
              setReviewBase(nextReview.enabled);
              setReviewDraft(nextReview.enabled);
              setNote({
                kind: 'ok',
                text: '已保存：启用 ' + body.enabled.length + ' 项性能指标、' + nextAspects.enabled.length + ' 项配方条件；' + reviewLabel + (nextReview.enabled ? '已开启' : '已关闭') + '。下一次抽取立即生效。',
              });
              setSaving(false);
              if (onSummary) onSummary(body);
            })
            .catch(function (err) {
              setNote({ kind: 'err', text: '保存失败：' + errorMessage(err).replace(/^保存失败：/, '') });
              setSaving(false);
            });
        }

        function renderGroup(group, selected, onToggle, onToggleGroup) {
          var names = group.items.map(function (item) { return item.name; });
          var picked = names.filter(function (name) { return selected.indexOf(name) >= 0; }).length;
          var allPicked = picked === names.length;
          return h('div', {
            key: group.key,
            role: 'group',
            'aria-label': group.label,
            style: {
              border: '1px solid ' + C.border, borderRadius: 12, padding: 12,
              background: C.layer3, display: 'flex', flexDirection: 'column',
              gap: 8, minWidth: 0,
            },
          },
            h('div', {
              style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '0 2px' },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 } },
                h('span', { style: { width: 8, height: 8, borderRadius: 999, background: group.color, flexShrink: 0 } }),
                h('span', { style: { fontSize: 13, fontWeight: 650, color: C.primary, whiteSpace: 'nowrap' } }, group.label),
                group.en ? h('span', { style: { fontSize: 11, color: C.tertiary, letterSpacing: '0.02em' } }, group.en) : null,
              ),
              h('button', {
                type: 'button',
                disabled: saving,
                onClick: function () { onToggleGroup(group); },
                style: {
                  appearance: 'none', border: 0, background: 'transparent', padding: '2px 4px',
                  font: 'inherit', fontSize: 11.5, fontWeight: 600,
                  color: picked > 0 ? group.color : C.tertiary,
                  cursor: saving ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap',
                },
              }, allPicked ? '取消本组' : '全选本组'),
            ),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              group.items.map(function (item) {
                var on = selected.indexOf(item.name) >= 0;
                return h('label', {
                  key: item.name,
                  style: {
                    display: 'flex', alignItems: 'flex-start', gap: 9, padding: '9px 10px',
                    borderRadius: 9,
                    border: '1px solid ' + (on ? group.color + '55' : 'transparent'),
                    background: on ? group.color + '0d' : 'transparent',
                    cursor: saving ? 'not-allowed' : 'pointer',
                    opacity: saving ? 0.65 : 1,
                    transition: 'background 120ms ease, border-color 120ms ease',
                  },
                },
                  h('input', {
                    type: 'checkbox',
                    checked: on,
                    disabled: saving,
                    onChange: function () { onToggle(item.name); },
                    style: {
                      accentColor: group.color, width: 15, height: 15, margin: '2px 0 0',
                      flexShrink: 0, cursor: saving ? 'not-allowed' : 'pointer',
                    },
                  }),
                  h('span', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 } },
                    h('span', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 } },
                      h('span', { style: { fontSize: 12.5, fontWeight: 550, lineHeight: 1.45, color: C.primary } }, item.label),
                      item.unit ? h('span', {
                        style: {
                          fontSize: 10.5, lineHeight: 1.3, padding: '1px 6px', borderRadius: 5,
                          background: C.layer2, border: '1px solid ' + C.border, color: C.secondary,
                          whiteSpace: 'nowrap', fontFamily: FONT_MONO, flexShrink: 0,
                        },
                      }, item.unit) : null,
                    ),
                    item.hint ? h('span', { style: { fontSize: 11, lineHeight: 1.5, color: C.tertiary } }, item.hint) : null,
                  ),
                );
              }),
            ),
          );
        }

        var body = null;
        if (loading) {
          body = h('div', {
            role: 'status',
            style: { padding: '18px 0', fontSize: 12.5, color: C.secondary },
          }, '正在读取抓取设置…');
        } else if (error) {
          body = h('div', { role: 'alert', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h('div', {
              style: {
                padding: '10px 12px', borderRadius: 10, fontSize: 12, lineHeight: 1.6,
                color: C.danger, background: 'rgba(185,28,28,0.08)', border: '1px solid rgba(185,28,28,0.22)',
              },
            }, '无法读取抓取设置：' + error),
            h('div', null, primaryButton('重试', false, function () { setReload(reload + 1); })),
          );
        } else if (payload) {
          body = h(React.Fragment, null,
            h('div', {
              style: {
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(' + (compact ? 190 : 230) + 'px, 1fr))',
                gap: 12, alignItems: 'stretch',
              },
            }, catalog.map(function (group) { return renderGroup(group, draft, toggle, toggleGroup); })
              .concat(aspectsCatalog.map(function (group) { return renderGroup(group, aspectsDraft, toggleAspect, toggleAspectGroup); }))),
            h('div', {
              role: 'group',
              'aria-label': '复核设置',
              'data-psa-review-setting': 'true',
              style: {
                border: '1px solid ' + (reviewDraft ? 'rgba(15,118,110,0.35)' : C.border),
                borderRadius: 12, padding: compact ? '10px 12px' : '12px 14px',
                background: reviewDraft ? 'rgba(15,118,110,0.06)' : C.layer3,
                display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12,
              },
            },
              h('label', {
                style: { display: 'flex', alignItems: 'flex-start', gap: 10, minWidth: 0, flex: 1, cursor: saving ? 'not-allowed' : 'pointer' },
              },
                h('input', {
                  type: 'checkbox',
                  role: 'switch',
                  'aria-checked': reviewDraft ? 'true' : 'false',
                  'data-psa-review-toggle': 'true',
                  checked: reviewDraft,
                  disabled: saving,
                  onChange: toggleReview,
                  style: { accentColor: '#0f766e', width: 16, height: 16, margin: '2px 0 0', flexShrink: 0, cursor: saving ? 'not-allowed' : 'pointer' },
                }),
                h('span', { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
                  h('span', { style: { fontSize: 13, fontWeight: 650, color: C.primary } }, reviewLabel),
                  h('span', { style: { fontSize: 11.5, lineHeight: 1.6, color: C.secondary } }, reviewDescription),
                ),
              ),
              h('span', {
                'data-psa-review-state': reviewDraft ? 'on' : 'off',
                style: {
                  fontSize: 11.5, fontWeight: 650, padding: '4px 9px', borderRadius: 999, whiteSpace: 'nowrap',
                  color: reviewDraft ? C.ok : C.secondary,
                  background: reviewDraft ? 'rgba(15,118,110,0.10)' : C.layer2,
                  border: '1px solid ' + (reviewDraft ? 'rgba(15,118,110,0.25)' : C.border),
                },
              }, reviewDraft ? '已开启' : '已关闭'),
            ),
            draft.length === 0 ? h('div', {
              role: 'alert',
              style: {
                padding: '10px 12px', borderRadius: 10, fontSize: 12, lineHeight: 1.6,
                color: '#b45309', background: 'rgba(245,158,11,0.10)', border: '1px solid rgba(245,158,11,0.28)',
              },
            }, '至少保留一个启用的性能指标后才能保存。可以点击「恢复已保存」撤销当前改动。') : null,
            note ? h('div', {
              role: note.kind === 'err' ? 'alert' : 'status',
              style: {
                padding: '9px 12px', borderRadius: 10, fontSize: 12, lineHeight: 1.6,
                color: note.kind === 'err' ? C.danger : C.ok,
                background: note.kind === 'err' ? 'rgba(185,28,28,0.08)' : 'rgba(15,118,110,0.09)',
                border: '1px solid ' + (note.kind === 'err' ? 'rgba(185,28,28,0.22)' : 'rgba(15,118,110,0.24)'),
              },
            }, note.text) : null,
            compact ? null : h('div', {
              style: {
                display: 'flex', gap: 8, alignItems: 'flex-start', padding: '10px 12px',
                borderRadius: 10, background: 'rgba(37,99,235,0.06)',
                border: '1px solid rgba(37,99,235,0.14)', fontSize: 11.5, lineHeight: 1.65, color: C.secondary,
              },
            },
              h('span', {
                style: {
                  flexShrink: 0, color: C.accent, fontWeight: 700, fontSize: 12, lineHeight: '18px',
                  width: 16, height: 16, borderRadius: 999, border: '1px solid rgba(37,99,235,0.35)',
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'Georgia, serif',
                },
              }, 'i'),
              h('span', null,
                '保存后，下一次 ',
                h('code', {
                  style: {
                    fontFamily: FONT_MONO, fontSize: 11, padding: '1px 5px', borderRadius: 4,
                    background: C.layer3, color: C.primary,
                  },
                }, 'psa_extract'),
                ' 只按勾选的性能指标和配方条件抽取：未勾选的性能值、配方组分、工艺步骤或配方上下文不会进入本次模型提示与结果校验；样品标签、体系类别和测试条件原文仍保留，用于性能数据关联和单位换算。已有批次、ML 数据集和缓存不会被改写。',
              ),
            ),
            h('div', {
              style: {
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                gap: 10, flexWrap: 'wrap', paddingTop: 2,
              },
            },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' } },
                ghostButton('全选', saving || (draft.length === allNames.length && aspectsDraft.length === allAspectNames.length), function () { selectAll(true); }),
                ghostButton('清空', saving || (draft.length === 0 && aspectsDraft.length === 0), function () { selectAll(false); }),
                ghostButton('恢复已保存', saving || !dirty, restoreSaved),
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
                version ? h('span', { style: { fontSize: 11, color: C.tertiary, whiteSpace: 'nowrap' } }, (compact ? 'v' : 'psa-lit-extractor v') + version) : null,
                primaryButton(saving ? '保存中…' : (dirty ? '保存更改' : '已保存'), !canSave, save),
              ),
            ),
          );
        }

        var heading = compact ? null : h('div', { style: { minWidth: 240, flex: '1 1 280px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 9, marginBottom: 5 } },
            h('span', {
              style: {
                width: 26, height: 26, borderRadius: 8, flexShrink: 0, color: '#fff',
                background: 'linear-gradient(135deg, #2563eb, #0f766e)',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              },
              'aria-hidden': true,
            }, h('svg', {
              width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
              strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round',
            }, h('path', { d: 'M5 12.5l4.2 4.2L19 7' }))),
            h('h3', { style: { margin: 0, fontSize: 15, fontWeight: 650, lineHeight: 1.4, color: C.primary } }, '压敏胶抓取设置'),
          ),
          h('p', { style: { margin: 0, fontSize: 12.5, lineHeight: 1.65, color: C.secondary } },
            '勾选希望从文献中抽取的性能指标和配方条件。只有勾选的内容会进入模型提示与结果校验；配方条件分为配方组分、工艺步骤和配方上下文。'),
        );
        var statusRow = payload ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', paddingTop: compact ? 0 : 3 } },
          compact ? h('span', { style: { fontSize: 12, lineHeight: 1.5, color: C.secondary, marginRight: 2 } }, '只影响之后的抽取') : null,
          dirty ? h('span', {
            style: {
              fontSize: 12, fontWeight: 500, padding: '5px 10px', borderRadius: 999,
              color: '#b45309', background: 'rgba(245,158,11,0.14)',
              border: '1px solid rgba(245,158,11,0.28)', whiteSpace: 'nowrap',
            },
          }, '有未保存更改') : null,
          h('span', {
            style: {
              fontSize: 12.5, fontWeight: 600, padding: '5px 11px', borderRadius: 999,
              color: C.accent, background: 'rgba(37,99,235,0.10)',
              border: '1px solid rgba(37,99,235,0.20)', whiteSpace: 'nowrap',
            },
          }, draft.length + ' / ' + allNames.length + ' 已启用'),
          h('span', {
            style: {
              fontSize: 12.5, fontWeight: 600, padding: '5px 11px', borderRadius: 999,
              color: '#b45309', background: 'rgba(180,83,9,0.10)',
              border: '1px solid rgba(180,83,9,0.22)', whiteSpace: 'nowrap',
            },
          }, '配方 ' + aspectsDraft.length + ' / ' + allAspectNames.length + ' 已启用'),
          h('span', {
            'data-psa-review-badge': reviewDraft ? 'on' : 'off',
            style: {
              fontSize: 12.5, fontWeight: 600, padding: '5px 11px', borderRadius: 999,
              color: reviewDraft ? C.ok : C.secondary, background: reviewDraft ? 'rgba(15,118,110,0.10)' : C.layer3,
              border: '1px solid ' + (reviewDraft ? 'rgba(15,118,110,0.24)' : C.border), whiteSpace: 'nowrap',
            },
          }, '复核 ' + (reviewDraft ? '开' : '关')),
        ) : null;
        var rootStyle = compact ? {
          color: C.primary, display: 'flex', flexDirection: 'column', gap: 14,
          boxSizing: 'border-box', minWidth: 0,
        } : {
          border: '1px solid ' + C.border, borderRadius: 16, padding: '18px 20px',
          background: C.layer2, color: C.primary, display: 'flex', flexDirection: 'column',
          gap: 16, boxSizing: 'border-box',
        };

        return h('div', { style: rootStyle },
          heading || statusRow ? h('div', {
            style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' },
          }, heading, statusRow) : null,
          body,
        );
      };
    }

    function makeQuickEntry(React) {
      var h = React.createElement;
      var useState = React.useState;
      var useEffect = React.useEffect;
      var useRef = React.useRef;
      var useLayoutEffect = typeof React.useLayoutEffect === 'function' ? React.useLayoutEffect : React.useEffect;
      var QuickCard = makeCard(React, { compact: true });
      var PANEL_ID = 'psa-metrics-quick-panel';

      return function QuickEntry(props) {
        var wide = !!(props && props.wide);
        var openState = useState(false);
        var open = openState[0], setOpen = openState[1];
        var summaryState = useState('');
        var summary = summaryState[0], setSummary = summaryState[1];
        var anchorState = useState(null);
        var anchor = anchorState[0], setAnchor = anchorState[1];
        var hoverState = useState(false);
        var hovered = hoverState[0], setHovered = hoverState[1];
        var focusState = useState(false);
        var focused = focusState[0], setFocused = focusState[1];
        var rootRef = useRef(null);
        var buttonRef = useRef(null);

        function noticeSummary(body) {
          if (body && Array.isArray(body.enabled) && Array.isArray(body.all)) {
            var fa = body.formulationAspects;
            setSummary(body.enabled.length + '/' + body.all.length
              + (fa && Array.isArray(fa.enabled) && Array.isArray(fa.all) ? ' · ' + fa.enabled.length + '/' + fa.all.length : '')
              + ' · 复核' + (body.review && body.review.enabled === false ? '关' : '开'));
          }
        }

        // Keep the trigger count in sync from first paint, without opening the panel.
        useEffect(function () {
          var alive = true;
          fetch(ROUTE, { method: 'GET', headers: { accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' })
            .then(readJsonResponse)
            .then(function (body) {
              if (!alive || !body || !Array.isArray(body.enabled) || !Array.isArray(body.all)) return;
              noticeSummary(body);
            })
            .catch(function () {});
          return function () { alive = false; };
        }, []);

        // The host footer is a row. Two full-width actions would overflow it sideways
        // (the shipped "Plugins" action is 100% wide), so let this footer stack its actions.
        useEffect(function () {
          var root = rootRef.current;
          if (!root || typeof root.closest !== 'function') return undefined;
          var outlet = root.closest('[data-slot="sidebar.footer.action"]');
          var container = outlet && outlet.parentElement;
          if (!container) return undefined;
          var previous = container.style.flexDirection;
          container.style.flexDirection = 'column';
          return function () { container.style.flexDirection = previous; };
        }, []);

        useEffect(function () {
          if (!open) return undefined;
          function onPointerDown(event) {
            var root = rootRef.current;
            if (root && event.target && typeof root.contains === 'function' && !root.contains(event.target)) setOpen(false);
          }
          function onKeyDown(event) {
            if (event.key !== 'Escape') return;
            setOpen(false);
            if (buttonRef.current && typeof buttonRef.current.focus === 'function') buttonRef.current.focus();
          }
          document.addEventListener('pointerdown', onPointerDown, true);
          document.addEventListener('keydown', onKeyDown);
          return function () {
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown);
          };
        }, [open]);

        useLayoutEffect(function () {
          if (!open) return undefined;
          function measure() {
            var root = rootRef.current;
            if (!root || typeof root.getBoundingClientRect !== 'function') return;
            var rect = root.getBoundingClientRect();
            var vw = window.innerWidth || 1280;
            var vh = window.innerHeight || 800;
            var width = Math.min(500, Math.max(280, vw - 24));
            var left = Math.max(12, Math.min(rect.left, vw - width - 12));
            var bottom = Math.max(12, vh - rect.top + 8);
            // Leave 12px above the panel: cap its height to the space between the trigger and the
            // top of the viewport, otherwise a popup opened from the sidebar footer clips its header.
            var maxHeight = Math.max(120, Math.min(720, Math.round(vh * 0.82), Math.round(rect.top - 20)));
            setAnchor({ left: Math.round(left), bottom: Math.round(bottom), width: Math.round(width), maxHeight: maxHeight });
          }
          measure();
          window.addEventListener('resize', measure);
          return function () { window.removeEventListener('resize', measure); };
        }, [open, wide]);

        function closeAndFocus() {
          setOpen(false);
          if (buttonRef.current && typeof buttonRef.current.focus === 'function') buttonRef.current.focus();
        }

        function toggleOpen() {
          if (open) {
            setOpen(false);
          } else {
            setAnchor(null);
            setOpen(true);
          }
        }

        var triggerStyle = wide ? {
          appearance: 'none', border: 0, width: 'calc(100% + 4px)', margin: '0 -2px', height: 42,
          padding: '0 10px 0 8px', display: 'inline-flex', alignItems: 'center', gap: 9,
          flex: 'none', borderRadius: 12, font: 'inherit', fontSize: 14, fontWeight: 500,
          color: 'var(--dsw-alias-label-primary, inherit)', textAlign: 'left', cursor: 'pointer',
          background: open || hovered ? 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.12))' : 'transparent',
          outline: focused ? '2px solid ' + C.accent : 'none', outlineOffset: 1,
          transition: 'background 120ms ease',
        } : {
          appearance: 'none', border: 0, width: 36, height: 36, padding: 0, margin: 0,
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          borderRadius: '50%', cursor: 'pointer',
          background: open || hovered ? 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.12))' : 'transparent',
          outline: focused ? '2px solid ' + C.accent : 'none', outlineOffset: 1,
          transition: 'background 120ms ease',
        };

        var icon = h('span', {
          'aria-hidden': true,
          style: {
            width: 24, height: 24, borderRadius: 7, flexShrink: 0, color: '#fff',
            background: 'linear-gradient(135deg, #2563eb, #0f766e)',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          },
        }, h('svg', {
          width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        }, h('path', { d: 'M5 12.5l4.2 4.2L19 7' })));

        var panel = null;
        if (open && anchor) {
          panel = h('section', {
            id: PANEL_ID,
            role: 'dialog',
            'aria-label': '压敏胶抓取设置',
            style: {
              position: 'fixed', left: anchor.left, bottom: anchor.bottom, width: anchor.width,
              zIndex: 31, isolation: 'isolate', display: 'flex', flexDirection: 'column',
              maxHeight: anchor.maxHeight, boxSizing: 'border-box', overflow: 'hidden',
              borderRadius: 14, border: '1px solid var(--dsw-alias-border-l1, ' + C.border + ')',
              background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
              backdropFilter: 'var(--dsw-menu-backdrop-filter)',
              color: C.primary,
              boxShadow: 'var(--dsw-elevation-prominent, 0 18px 48px rgba(0,0,0,0.28))',
            },
          },
            h('div', {
              style: {
                flex: 'none', display: 'flex', alignItems: 'center', gap: 10,
                padding: '13px 14px 11px 16px', borderBottom: '1px solid ' + C.border,
              },
            },
              h('span', {
                'aria-hidden': true,
                style: {
                  width: 28, height: 28, borderRadius: 8, flexShrink: 0, color: '#fff',
                  background: 'linear-gradient(135deg, #2563eb, #0f766e)',
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                },
              }, h('svg', {
                width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
                strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round',
              }, h('path', { d: 'M5 12.5l4.2 4.2L19 7' }))),
              h('div', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 } },
                h('span', { style: { fontSize: 14, fontWeight: 650, lineHeight: 1.4, color: C.primary } }, '压敏胶抓取设置'),
                h('span', { style: { fontSize: 11.5, lineHeight: 1.45, color: C.tertiary } }, '勾选后保存，下一次抽取即按新范围执行'),
              ),
              h('button', {
                type: 'button',
                onClick: closeAndFocus,
                'aria-label': '关闭抓取设置',
                title: '关闭',
                style: {
                  appearance: 'none', border: 0, background: 'transparent', color: C.secondary,
                  width: 30, height: 30, padding: 0, borderRadius: 8, cursor: 'pointer',
                  fontSize: 19, lineHeight: '28px', flexShrink: 0,
                },
              }, '×'),
            ),
            h('div', {
              style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 16px 16px', boxSizing: 'border-box' },
            }, h(QuickCard, { onSummary: noticeSummary })),
          );
        }

        var rootStyle = wide
          ? { position: 'relative', width: '100%', height: 42, margin: '8px 0 0', display: 'flex', alignItems: 'center', flex: 'none' }
          : { position: 'relative', width: 36, height: 36, margin: '4px 0 0', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' };

        return h('div', { ref: rootRef, style: rootStyle, 'data-psa-metrics-entry': '1' },
          h('button', {
            ref: buttonRef,
            type: 'button',
            title: wide ? '设置允许抽取的压敏胶性能指标与配方条件' : '压敏胶抓取设置',
            'aria-label': '压敏胶抓取设置' + (summary ? '，已启用 ' + summary : ''),
            'aria-haspopup': 'dialog',
            'aria-expanded': open,
            'aria-controls': PANEL_ID,
            onClick: toggleOpen,
            onMouseEnter: function () { setHovered(true); },
            onMouseLeave: function () { setHovered(false); },
            onFocus: function () { setFocused(true); },
            onBlur: function () { setFocused(false); },
            style: triggerStyle,
          },
            icon,
            wide ? h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, '压敏胶指标') : null,
            wide && summary ? h('span', {
              style: {
                fontSize: 11, lineHeight: 1.4, padding: '1px 6px', borderRadius: 999,
                background: 'rgba(37,99,235,0.10)', color: C.accent,
                border: '1px solid rgba(37,99,235,0.20)', fontVariantNumeric: 'tabular-nums',
                fontWeight: 600, flexShrink: 0,
              },
            }, summary) : null,
          ),
          panel,
        );
      };
    }

    function apply(ctx) {
      if (!ctx || typeof ctx.inject !== 'function') return;
      ctx.inject(['slots'], function (scope) {
        var react;
        try {
          react = require('react');
        } catch (err) {
          console.error('[psa-lit-extractor] metrics card skipped: ' + (err && err.message ? err.message : err));
          return;
        }
        if (!react || typeof react.createElement !== 'function') return;
        var Card = makeCard(react);
        scope.slots.inject('plugins.bundle.config', function* () {
          yield scope.slots.register({ name: 'plugins.bundle.config', key: '@local/psa-lit-extractor' }, Card);
        });
        var QuickEntry = makeQuickEntry(react);
        scope.slots.inject('sidebar.footer.action', function* () {
          yield scope.slots.register({
            name: 'sidebar.footer.action', id: 'psa-lit-extractor-metrics', order: 20, label: '压敏胶指标',
          }, QuickEntry);
        });
      });
    }

    exports.apply = apply;
    exports.inject = [];
    exports.__card = { makeCard: makeCard, makeQuickEntry: makeQuickEntry, sameSet: sameSet };
    return module.exports;
  },
});
