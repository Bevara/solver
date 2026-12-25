/*
 *  What the page can ask of the pids of the session: their properties, and
 *  what the filters found in the file (metadata() of the universal tags).
 *
 *  A filter that reads a file format says what the file says of itself with
 *  one string property on its output pid, "Metadata", a JSON object:
 *
 *    { "common": { "make": "...", "date": "...", "width": 700, "contents": 1 },
 *      "<standard>": { the fields, as the standard names them },
 *      "blobs": [ { "name": "icc", "size": 3144 } ] }
 *
 *  The property is set with the others, before the first packet: it is there
 *  long before the picture is decoded. Several filters of a chain may each
 *  have one (an archive, then the picture in it): they are merged, the filter
 *  closest to the source first.
 */

#include <emscripten/emscripten.h> // before gpac/filters.h, which opens an extern "C"
#include <gpac/filters.h>

#include "rapidjson/document.h"
#include <rapidjson/stringbuffer.h>
#include <rapidjson/writer.h>

#include <math.h>
#include <string.h>
#include <string>

using namespace rapidjson;

extern "C" {
#include "filter_register.h"
}

#define METADATA "Metadata"

extern "C" GF_FilterSession *session;

/* the answer, kept once the session and its pids are gone */
static std::string last_metadata;
static bool watching = false, stop_when_found = false;
static int turns = 0;

/* Adds the members of `from` that `to` does not have. "common" is completed
 * field by field, and the lists ("blobs") are put end to end. */
static void merge(Value &to, const Value &from, Document::AllocatorType &a)
{
  for (Value::ConstMemberIterator m = from.MemberBegin(); m != from.MemberEnd(); ++m)
  {
    Value::MemberIterator known = to.FindMember(m->name);
    if (known == to.MemberEnd())
      to.AddMember(Value(m->name, a), Value(m->value, a), a);
    else if (known->value.IsArray() && m->value.IsArray())
      for (const Value &v : m->value.GetArray())
        known->value.PushBack(Value(v, a), a);
    else if (known->value.IsObject() && m->value.IsObject() && m->name == "common")
      merge(known->value, m->value, a);
  }
}

static std::string to_text(const Value &v)
{
  StringBuffer text;
  Writer<StringBuffer> writer(text);
  v.Accept(writer);
  return text.GetString();
}

/* empty if no filter has any */
static std::string collect()
{
  Document out;
  std::string previous;
  out.SetObject();
  gf_fs_lock_filters(session, GF_TRUE);
  for (u32 i = 0; i < gf_fs_get_filters_count(session); i++)
  {
    GF_Filter *filter = gf_fs_get_filter(session, i);
    for (u32 j = 0; filter && j < gf_filter_get_opid_count(filter); j++)
    {
      const GF_PropertyValue *p = gf_filter_pid_get_property_str(gf_filter_get_opid(filter, j), METADATA);
      /* the filters down the chain copy the properties of their input */
      if (!p || !p->value.string || previous == p->value.string)
        continue;
      previous = p->value.string;
      Document one(&out.GetAllocator());
      one.Parse(p->value.string);
      if (!one.HasParseError() && one.IsObject())
        merge(out, one, out.GetAllocator());
    }
  }
  gf_fs_lock_filters(session, GF_FALSE);
  return out.ObjectEmpty() ? std::string() : to_text(out);
}

/* whether a filter with inputs and no output, a sink, has taken a packet */
static bool data_at_the_end()
{
  bool there = false;
  gf_fs_lock_filters(session, GF_TRUE);
  for (u32 i = 0; !there && i < gf_fs_get_filters_count(session); i++)
  {
    GF_FilterStats stats;
    memset(&stats, 0, sizeof(stats));
    if (gf_fs_get_filter_stats(session, i, &stats) == GF_OK && stats.nb_pid_in && !stats.nb_pid_out && stats.nb_in_pck)
      there = true;
  }
  gf_fs_lock_filters(session, GF_FALSE);
  return there;
}

static Value property_value(u32 p4cc, const GF_PropertyValue *p, Document::AllocatorType &a)
{
  char text[GF_PROP_DUMP_ARG_SIZE];
  double d;
  /* these are numbers to GPAC, and have names */
  if (p4cc != GF_PROP_PID_STREAM_TYPE && p4cc != GF_PROP_PID_CODECID)
    switch (p->type)
    {
    case GF_PROP_BOOL: return Value(p->value.boolean ? true : false);
    case GF_PROP_UINT: return Value((unsigned)p->value.uint);
    case GF_PROP_SINT: return Value((int)p->value.sint);
    case GF_PROP_LUINT: return Value((uint64_t)p->value.longuint);
    case GF_PROP_LSINT: return Value((int64_t)p->value.longsint);
    case GF_PROP_FLOAT:
    case GF_PROP_DOUBLE:
      d = p->type == GF_PROP_FLOAT ? FIX2FLT(p->value.fnumber) : p->value.number;
      if (isfinite(d))
        return Value(d);
      break;
    default: break;
    }
  const char *s = gf_props_dump(p4cc, p, text, GF_PROP_DUMP_DATA_NONE);
  return Value(s ? s : "", a);
}

/* The end of a session that only reads the metadata: a sink for whatever a
 * filter has read, compressed or not, but not for the file itself. */
static GF_Err metaout_configure_pid(GF_Filter *filter, GF_FilterPid *pid, Bool is_remove)
{
  if (!is_remove)
  {
    GF_FilterEvent evt;
    gf_filter_pid_init_play_event(pid, &evt, 0, 1.0, "metaout");
    gf_filter_pid_send_event(pid, &evt);
  }
  return GF_OK;
}

static GF_Err metaout_process(GF_Filter *filter)
{
  bool over = true;
  for (u32 i = 0; i < gf_filter_get_ipid_count(filter); i++)
  {
    GF_FilterPid *pid = gf_filter_get_ipid(filter, i);
    while (gf_filter_pid_get_packet(pid))
      gf_filter_pid_drop_packet(pid);
    if (!gf_filter_pid_is_eos(pid))
      over = false;
  }
  return over ? GF_EOS : GF_OK;
}

static const GF_FilterRegister *metaout_register(GF_FilterSession *)
{
  static const u32 types[] = { GF_STREAM_VISUAL, GF_STREAM_AUDIO, GF_STREAM_TEXT, GF_STREAM_METADATA };
  static GF_FilterCapability caps[6];
  static GF_FilterRegister reg;
  for (u32 i = 0; i < 4; i++)
  {
    caps[i].code = GF_PROP_PID_STREAM_TYPE;
    caps[i].val = PROP_UINT(types[i]);
    caps[i].flags = GF_CAPS_INPUT;
  }
  caps[4].code = GF_PROP_PID_UNFRAMED;
  caps[4].val = PROP_BOOL(GF_TRUE);
  caps[4].flags = GF_CAPS_INPUT_EXCLUDED;
  /* any codec: GPAC links no output that names one to an input that says
   * nothing about it */
  caps[5].code = GF_PROP_PID_CODECID;
  caps[5].val = PROP_UINT(GF_CODECID_NONE);
  caps[5].flags = GF_CAPS_INPUT_EXCLUDED;
  reg.name = "metaout";
  reg.max_extra_pids = (u32)-1;
  reg.caps = caps;
  reg.nb_caps = 6;
  reg.configure_pid = metaout_configure_pid;
  reg.process = metaout_process;
  return &reg;
}

extern "C"
{
  /* The output pids of every filter with all their properties, as a JSON
   * array: [{"filter": "rfraw", "pid": "PID1", "connected": true,
   * "properties": {"StreamType": "Visual", "CodecID": ..., "Width": 700}}].
   * What a pid is, when nothing takes it included, is what a page needs to
   * look for the module that would. "Metadata" has its own answer. */
  const char *describe_pids()
  {
    static std::string text;
    Document out;
    Document::AllocatorType &a = out.GetAllocator();
    out.SetArray();
    if (session)
    {
      gf_fs_lock_filters(session, GF_TRUE);
      for (u32 i = 0; i < gf_fs_get_filters_count(session); i++)
      {
        GF_Filter *filter = gf_fs_get_filter(session, i);
        for (u32 j = 0; filter && j < gf_filter_get_opid_count(filter); j++)
        {
          GF_FilterPid *pid = gf_filter_get_opid(filter, j);
          const GF_PropertyValue *p;
          const char *name, *pid_name = gf_filter_pid_get_name(pid), *filter_name = gf_filter_get_name(filter);
          u32 idx = 0, p4cc = 0;
          Value one(kObjectType), properties(kObjectType);
          while ((p = gf_filter_pid_enum_properties(pid, &idx, &p4cc, &name)))
          {
            if (p4cc)
              name = gf_props_4cc_get_name(p4cc);
            if (name && strcmp(name, METADATA))
              properties.AddMember(Value(name, a), property_value(p4cc, p, a), a);
          }
          one.AddMember("filter", Value(filter_name ? filter_name : "", a), a);
          one.AddMember("pid", Value(pid_name ? pid_name : "", a), a);
          one.AddMember("connected", Value(gf_filter_pid_enum_destinations(pid, 0) != NULL), a);
          one.AddMember("properties", properties, a);
          out.PushBack(one, a);
        }
      }
      gf_fs_lock_filters(session, GF_FALSE);
    }
    text = to_text(out);
    return text.c_str();
  }

  /* The metadata of the file as a JSON object, "null" if no filter gave any.
   * Works during the session and after it. */
  const char *get_metadata()
  {
    if (session)
    {
      std::string found = collect();
      if (!found.empty())
        last_metadata = found;
    }
    return last_metadata.empty() ? "null" : last_metadata.c_str();
  }

  /* Called by the loader before the session starts: hand the metadata over
   * as soon as they are known (Module.on_metadata), and with stop, end the
   * session there, nothing being decoded. */
  void watch_metadata(int stop)
  {
    watching = true;
    stop_when_found = stop != 0;
    static bool registered = false;
    if (stop && !registered)
      gf_filter_auto_register("metaout", metaout_register);
    registered = registered || stop;
  }

  /* How many times the session has run: how the loader tells one that a trap
   * has killed from one that works. */
  int session_turns()
  {
    return turns;
  }

  /* Called by gpac.c between two runs of the session. The page is answered
   * once: with the metadata as soon as a filter gives some, or with "null"
   * once data reach the end of the chain, every filter having had its say by
   * then - a session may play in a loop and never end. */
  void check_metadata()
  {
    turns++;
    if (!watching || !session)
      return;
    std::string found = collect();
    if (found.empty() && !data_at_the_end())
      return;
    watching = false;
    last_metadata = found;
    EM_ASM({ if (typeof Module.on_metadata == 'function') Module.on_metadata(UTF8ToString($0)); },
           found.empty() ? "null" : last_metadata.c_str());
    if (stop_when_found)
      gf_fs_abort(session, GF_FS_FLUSH_NONE);
  }
}
