import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { guard } from '@/lib/requireTenant';
import { mayWriteCompany, NO_COMPANY_WRITE } from '@/lib/agent/core';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tabType = searchParams.get('tabType') || 'manual';
  // only the caller's own workspace catalogue
  const g = await guard(request, searchParams.get('tenantId'));
  if (!g.ok) return g.response;
  const tenantId = g.tenantId;

  try {
    const { data: entries, error: entriesError } = await supabase
      .from('master_data_entries')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('tab_type', tabType);

    if (entriesError) throw entriesError;

    const { data: values, error: valuesError } = await supabase
      .from('master_data_values')
      .select('*')
      // Note: We ideally filter values by entry_ids, but since tenant_id is on entries,
      // we can fetch all values and join in memory for simplicity, or use Supabase relations.
      // But for safety if dataset is huge, we should fetch values related to the fetched entries.
      .in('entry_id', entries?.map(e => e.id) || []);

    if (valuesError) throw valuesError;

    // Build the hierarchical tree
    const treeMap = new Map();
    entries?.forEach(entry => {
      treeMap.set(entry.id, { ...entry, values: [], children: [] });
    });

    values?.forEach(val => {
      if (treeMap.has(val.entry_id)) {
        treeMap.get(val.entry_id).values.push(val);
      }
    });

    const rootEntries: any[] = [];
    treeMap.forEach(entry => {
      if (entry.parent_id && treeMap.has(entry.parent_id)) {
        treeMap.get(entry.parent_id).children.push(entry);
      } else {
        rootEntries.push(entry);
      }
    });

    return NextResponse.json({ success: true, tree: rootEntries }, { status: 200 });
  } catch (err: any) {
    console.error('fetchMasterTree Error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { action, payload } = body;

    if (!action || !payload) {
      return NextResponse.json({ error: 'Action and payload required' }, { status: 400 });
    }

    // Every change is to the caller's own workspace: a row named by id must belong to it.
    const g = await guard(request, payload.tenant_id || null);
    if (!g.ok) return g.response;
    const tenantId = g.tenantId;
    // Company data is read only for agents: only managers and admins (or the server itself) change it
    if (g.ctx && !mayWriteCompany(g.ctx)) return NextResponse.json({ error: NO_COMPANY_WRITE }, { status: 403 });
    if (action === 'saveDiff') return NextResponse.json(await saveDiff(tenantId, payload));
    const entryOwned = async (entryId: any) => !!entryId && !!(await supabase.from('master_data_entries').select('id').eq('id', entryId).eq('tenant_id', tenantId).maybeSingle()).data;
    const valueOwned = async (valueId: any) => {
      if (!valueId) return false;
      const { data: v } = await supabase.from('master_data_values').select('entry_id').eq('id', valueId).maybeSingle();
      return !!v && entryOwned(v.entry_id);
    };
    const notFound = () => NextResponse.json({ error: 'Not found in this workspace.' }, { status: 404 });
    if (['addValueOption', 'bulkAddValues'].includes(action) && !(await entryOwned(payload.entry_id))) return notFound();
    if (['addValueOption', 'bulkAddValues'].includes(action) && payload.parent_value_id && !(await valueOwned(payload.parent_value_id))) return notFound();
    if (['editValueOption', 'deleteValueOption'].includes(action) && !(await valueOwned(payload.id))) return notFound();
    if (['editMasterKeyName', 'updateAIDescription', 'toggleAutoExtractable', 'deleteMasterKey'].includes(action) && !(await entryOwned(payload.id))) return notFound();
    if (action === 'createMasterKey' && payload.parent_id && !(await entryOwned(payload.parent_id))) return notFound();
    if (action === 'createMasterKey' || action === 'bulkImport') payload.tenant_id = tenantId;

    if (action === 'createMasterKey') {
      const { data, error } = await supabase.from('master_data_entries').insert({ tenant_id: tenantId, tab_type: payload.tab_type || 'manual', key_name: payload.key_name, parent_id: payload.parent_id || null }).select().single();
      if (error) throw error;
      return NextResponse.json({ success: true, data }, { status: 200 });
    }

    if (action === 'addValueOption') {
      const { data, error } = await supabase.from('master_data_values').insert({ entry_id: payload.entry_id, value_text: payload.value_text, parent_value_id: payload.parent_value_id ?? null, ...(payload.is_default != null ? { is_default: !!payload.is_default } : {}) }).select().single();
      if (error) throw error;
      return NextResponse.json({ success: true, data }, { status: 200 });
    }

    if (action === 'editValueOption') {
      const { data, error } = await supabase
        .from('master_data_values')
        .update({ value_text: payload.value_text })
        .eq('id', payload.id)
        .select()
        .single();
      if (error) throw error;
      return NextResponse.json({ success: true, data }, { status: 200 });
    }

    if (action === 'editMasterKeyName') {
      const { data, error } = await supabase
        .from('master_data_entries')
        .update({ key_name: payload.key_name })
        .eq('id', payload.id)
        .select()
        .single();
      if (error) throw error;
      return NextResponse.json({ success: true, data }, { status: 200 });
    }

    if (action === 'updateAIDescription') {
      const { data, error } = await supabase
        .from('master_data_entries')
        .update({ ai_description: payload.ai_description })
        .eq('id', payload.id)
        .select()
        .single();
      if (error) throw error;
      return NextResponse.json({ success: true, data }, { status: 200 });
    }

    if (action === 'toggleAutoExtractable') {
      const { data, error } = await supabase
        .from('master_data_entries')
        .update({ is_auto_extractable: payload.is_auto_extractable })
        .eq('id', payload.id)
        .select()
        .single();
      if (error) throw error;
      return NextResponse.json({ success: true, data }, { status: 200 });
    }

    if (action === 'deleteValueOption') {
      const { error } = await supabase.from('master_data_values').delete().eq('id', payload.id);
      if (error) throw error;
      return NextResponse.json({ success: true }, { status: 200 });
    }

    if (action === 'bulkAddValues') {
      // payload: { entry_id, values: string[], parent_value_id?: string | null }
      const rows = (payload.values || [])
        .map((v: string) => String(v || '').trim())
        .filter(Boolean)
        .map((value_text: string) => ({
          entry_id: payload.entry_id,
          value_text,
          parent_value_id: payload.parent_value_id ?? null,
        }));
      if (rows.length === 0) return NextResponse.json({ success: true, inserted: 0 }, { status: 200 });
      const { data, error } = await supabase
        .from('master_data_values')
        .upsert(rows, { onConflict: 'entry_id,value_text,parent_value_id', ignoreDuplicates: true })
        .select();
      if (error) throw error;
      return NextResponse.json({ success: true, inserted: data?.length || 0 }, { status: 200 });
    }

    if (action === 'bulkImport') {
      // payload: { tenant_id, tab_type, columns: [{key_name}], rows: string[][] }
      const { tenant_id, tab_type = 'manual', columns = [], rows = [] } = payload;
      if (!tenant_id || columns.length === 0) {
        return NextResponse.json({ error: 'tenant_id and columns required' }, { status: 400 });
      }

      // 1. Resolve (find-or-create) an entry per column, chaining parent_id left -> right.
      const entryIds: string[] = [];
      let parentId: string | null = null;
      for (const col of columns) {
        const keyName = String(col.key_name || '').trim();
        if (!keyName) throw new Error('Every mapped column needs a key_name');

        let query = supabase
          .from('master_data_entries')
          .select('id')
          .eq('tenant_id', tenant_id)
          .eq('tab_type', tab_type)
          .eq('key_name', keyName);
        query = parentId ? query.eq('parent_id', parentId) : query.is('parent_id', null);
        const { data: existing } = await query.maybeSingle();

        let entryId = existing?.id;
        if (!entryId) {
          const { data: created, error: cErr } = await supabase
            .from('master_data_entries')
            .insert({ tenant_id, tab_type, key_name: keyName, parent_id: parentId })
            .select('id')
            .single();
          if (cErr) throw cErr;
          entryId = created.id;
        }
        entryIds.push(entryId);
        parentId = entryId;
      }

      // 2. Walk each row left -> right, upserting values linked by parent_value_id.
      const valueCache = new Map<string, string>(); // `${entryId}|${parentValueId}|${text}` -> valueId
      let valuesCreated = 0;
      let rowsProcessed = 0;

      for (const row of rows) {
        let parentValueId: string | null = null;
        let broke = false;
        for (let i = 0; i < entryIds.length; i++) {
          const text = String(row[i] ?? '').trim();
          if (!text) { broke = true; break; } // can't link deeper cols without this parent
          const cacheKey = `${entryIds[i]}|${parentValueId ?? ''}|${text.toLowerCase()}`;
          let valueId: string | undefined = valueCache.get(cacheKey);
          if (!valueId) {
            const upRes: any = await supabase
              .from('master_data_values')
              .upsert(
                { entry_id: entryIds[i], value_text: text, parent_value_id: parentValueId },
                { onConflict: 'entry_id,value_text,parent_value_id' }
              )
              .select('id')
              .single();
            if (upRes.error) throw upRes.error;
            valueId = upRes.data.id as string;
            valueCache.set(cacheKey, valueId);
            valuesCreated++;
          }
          parentValueId = valueId ?? null;
        }
        if (!broke || parentValueId) rowsProcessed++;
      }

      return NextResponse.json(
        { success: true, entries: entryIds.length, valuesTouched: valuesCreated, rowsProcessed },
        { status: 200 }
      );
    }

    if (action === 'deleteMasterKey') {
      const { data, error } = await supabase.from('master_data_entries').delete().eq('id', payload.id);
      if (error) throw error;
      return NextResponse.json({ success: true, data }, { status: 200 });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (err: any) {
    console.error('Master Data POST Error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

/**
 * Everything changed in the grid since it was loaded, saved at once (the grid has a Save button and
 * never saves on its own). New rows carry temporary ids ("tmp-…") that later changes may refer to;
 * each is resolved as it is created, parents before children. Every real id must be this workspace's.
 */
type Diff = {
  tab_type?: string;
  entries?: { create?: Array<{ tmp: string; key_name: string; parent: string | null }>; update?: Array<{ id: string; key_name?: string; parent?: string | null; ai_description?: string | null }>; delete?: string[] };
  values?: { create?: Array<{ tmp: string; entry: string; parent: string | null; text: string }>; update?: Array<{ id: string; text?: string; parent?: string | null }>; delete?: string[] };
};
async function saveDiff(tenantId: string, d: Diff) {
  const tab = d.tab_type === 'auto' ? 'auto' : 'manual';
  const { data: ents } = await supabase.from('master_data_entries').select('id').eq('tenant_id', tenantId);
  const ownEntries = new Set((ents || []).map((e: any) => e.id));
  const ownValue = async (ids: string[]) => {
    const real = ids.filter((x) => x && !x.startsWith('tmp-'));
    if (!real.length) return true;
    for (let i = 0; i < real.length; i += 500) {
      const { data } = await supabase.from('master_data_values').select('id, entry_id').in('id', real.slice(i, i + 500));
      if ((data || []).length !== new Set(real.slice(i, i + 500)).size || (data || []).some((v: any) => !ownEntries.has(v.entry_id))) return false;
    }
    return true;
  };
  const E = d.entries || {}, V = d.values || {};
  const realEntries = [...(E.update || []).map((u) => u.id), ...(E.delete || []), ...(E.create || []).map((c) => c.parent), ...(V.create || []).map((c) => c.entry), ...(E.update || []).map((u) => u.parent)].filter((x): x is string => !!x && !x.startsWith('tmp-'));
  if (realEntries.some((id) => !ownEntries.has(id))) throw new Error('Not found in this workspace.');
  if (!(await ownValue([...(V.update || []).map((u) => u.id), ...(V.delete || []), ...(V.create || []).map((c) => c.parent || ''), ...(V.update || []).map((u) => u.parent || '')]))) throw new Error('Not found in this workspace.');

  const ids = new Map<string, string>();
  const real = (x: string | null | undefined) => (x == null ? null : x.startsWith('tmp-') ? ids.get(x) ?? undefined : x);

  // new keys, parents first
  let pending = [...(E.create || [])];
  while (pending.length) {
    const ready = pending.filter((c) => real(c.parent) !== undefined);
    if (!ready.length) throw new Error('A new column has no parent.');
    for (const c of ready) {
      const { data, error } = await supabase.from('master_data_entries').insert({ tenant_id: tenantId, tab_type: tab, key_name: String(c.key_name).trim().slice(0, 60), parent_id: real(c.parent) }).select('id').single();
      if (error) throw error;
      ids.set(c.tmp, data.id);
    }
    pending = pending.filter((c) => !ready.includes(c));
  }
  for (const u of E.update || []) {
    const patch: any = {};
    if (u.key_name != null) patch.key_name = String(u.key_name).trim().slice(0, 60);
    if (u.ai_description !== undefined) patch.ai_description = u.ai_description;
    if (u.parent !== undefined) { const p = real(u.parent); if (p === undefined) throw new Error('A moved column has no parent.'); patch.parent_id = p; }
    if (Object.keys(patch).length) { const { error } = await supabase.from('master_data_entries').update(patch).eq('id', u.id).eq('tenant_id', tenantId); if (error) throw error; }
  }
  // new values, a level at a time, in batches
  let vp = [...(V.create || [])];
  let created = 0;
  while (vp.length) {
    const ready = vp.filter((c) => real(c.entry) !== undefined && real(c.parent) !== undefined);
    if (!ready.length) throw new Error('A new value has no parent.');
    for (let i = 0; i < ready.length; i += 500) {
      const batch = ready.slice(i, i + 500).map((c) => ({ c, row: { entry_id: real(c.entry) as string, value_text: String(c.text).trim().slice(0, 500), parent_value_id: real(c.parent) ?? null } }));
      const { data, error } = await supabase.from('master_data_values').upsert(batch.map((b) => b.row), { onConflict: 'entry_id,value_text,parent_value_id' }).select('id, entry_id, value_text, parent_value_id');
      if (error) throw error;
      const k = (r: any) => `${r.entry_id}|${r.parent_value_id ?? ''}|${r.value_text}`;
      const byKey = new Map((data || []).map((r: any) => [k(r), r.id]));
      for (const b of batch) { const id = byKey.get(k(b.row)); if (!id) throw new Error(`Could not save "${b.row.value_text}".`); ids.set(b.c.tmp, id); }
      created += batch.length;
    }
    vp = vp.filter((c) => !ready.includes(c));
  }
  for (const u of V.update || []) {
    const patch: any = {};
    if (u.text != null) patch.value_text = String(u.text).trim().slice(0, 500);
    if (u.parent !== undefined) { const p = real(u.parent); if (p === undefined) throw new Error('A moved value has no parent.'); patch.parent_value_id = p; }
    if (Object.keys(patch).length) { const { error } = await supabase.from('master_data_values').update(patch).eq('id', u.id); if (error) throw error; }
  }
  const vd = (V.delete || []).filter((x) => !x.startsWith('tmp-'));
  for (let i = 0; i < vd.length; i += 500) { const { error } = await supabase.from('master_data_values').delete().in('id', vd.slice(i, i + 500)); if (error) throw error; }
  const ed = (E.delete || []).filter((x) => !x.startsWith('tmp-'));
  if (ed.length) { const { error } = await supabase.from('master_data_entries').delete().in('id', ed).eq('tenant_id', tenantId); if (error) throw error; }
  return { success: true, created, ids: Object.fromEntries(ids) };
}
