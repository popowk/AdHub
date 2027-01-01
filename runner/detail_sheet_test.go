package main

import (
	"archive/zip"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSplitRejectedExport(t *testing.T) {
	task := detailTask{Kind: "hours", Start: "2026-04-01", End: "2026-04-03"}
	for _, fault := range []string{"", "identity", "date", "metric", "count", "clicks", "missing", "timeout", "single"} {
		t.Run("split_"+fault, func(t *testing.T) {
			var ranges []string
			load := func(q detailTask) (detailSheet, string) {
				ranges = append(ranges, q.Start[8:]+"-"+q.End[8:])
				out := detailSheet{Kind: "hours", Account: "123456", Start: q.Start, End: q.End, Metric: "转化数", Count: 1, Totals: []int64{100, 8, 2, 0}}
				if q.Start != q.End {
					out.Count = 2
					if q.Start == task.Start && q.End == task.End {
						out.Count = 3
					}
					for i := range out.Totals {
						out.Totals[i] *= int64(out.Count)
					}
					out.Rows = []detailLine{{Day: q.Start, Clicks: 91}}
					if fault == "timeout" {
						return out, "timeout"
					}
					return out, "pages"
				}
				out.Rows = []detailLine{{Day: q.Start, Cents: 100, Impressions: 8, Clicks: 2}}
				if q.End == task.End {
					switch fault {
					case "identity":
						out.Account = "123457"
					case "date":
						out.Rows[0].Day = task.Start
					case "metric":
						out.Metric = "线索留资数(计费时间)"
					case "count":
						out.Count++
					case "clicks":
						out.Rows[0].Clicks--
						out.Totals[2]--
					case "missing":
						return detailSheet{}, "loading"
					case "single":
						return out, "pages"
					}
				}
				return out, ""
			}
			got, reason := checkedExportRange(task, load)
			if fault == "" {
				if reason != "" || len(got.Rows) != 3 || got.Rows[0].Clicks != 2 || got.Rows[2].Day != task.End || strings.Join(ranges, ",") != "01-03,01-02,01-01,02-02,03-03" {
					t.Fatal(reason, got, ranges)
				}
			} else if reason == "" || fault == "timeout" && len(ranges) != 1 || fault == "missing" && reason != "loading" {
				t.Fatal(fault, reason, ranges)
			}
		})
	}
}

func TestDetailWorksheet(t *testing.T) {
	path := filepath.Join(t.TempDir(), "detail.xlsx")
	xmlRow := func(n int, columns ...string) string {
		var b strings.Builder
		fmt.Fprintf(&b, "<row r=\"%d\">", n)
		for i, c := range columns {
			fmt.Fprintf(&b, "<c r=\"%s%d\" t=\"str\"><v>%s</v></c>", labelForColumn(i), n, c)
		}
		return b.String() + "</row>"
	}
	write := func(raw string) {
		t.Helper()
		f, e := os.Create(path)
		if e != nil {
			t.Fatal(e)
		}
		z := zip.NewWriter(f)
		w, e := z.Create("xl/worksheets/sheet1.xml")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = fmt.Fprint(w, "<worksheet><sheetData>"+raw+"</sheetData></worksheet>"); e != nil {
			t.Fatal(e)
		}
		if z.Close() != nil || f.Close() != nil {
			t.Fatal("close")
		}
	}
	m := detailSheet{Account: "123456", Kind: "hours", Start: "2026-04-20", End: "2026-04-20", Count: 2, Totals: []int64{201, 1001, 4, 1}, Metric: "转化数"}
	const id = "9000000000000000001"
	head := xmlRow(1, "项目 ID", "时间-分时", "消耗（元）", "展示次数", "点击次数", m.Metric)
	data := head + xmlRow(2, "汇总", "", "2.01", "1,001", "4", "1") + xmlRow(3, id, m.Start+" 07:00", "1", "1,000", "3", "0") + xmlRow(4, id, m.Start+" 08:00", "1.01", "1", "1", "1")
	write(data)
	rows, e := readDetailSheet(path, m)
	if e != nil || len(rows) != 2 || rows[1].PlanID != id || rows[1].Bucket != "08" || rows[1].Cents != 101 || rows[0].Impressions != 1000 {
		t.Fatal(e, rows)
	}
	for _, test := range [][2]string{{"08:00", "07:00"}, {"08:00", "08:01"}, {"04-20", "04-19"}, {"2.01", "2.02"}, {"1,000", "100,0"}, {"1.01", "1.05"}, {"A3\" t=\"str", "A3\" t=\"n"}, {"<v>1.01", "<f>1+0.01</f><v>1.01"}, {"项目 ID", "素材 ID"}, {"点击次数", "展示次数"}, {"转化数", "转化率"}} {
		write(strings.Replace(data, test[0], test[1], 1))
		if _, e = readDetailSheet(path, m); e == nil {
			t.Errorf("accepted %v", test)
		}
	}
	m.Kind = "joined"
	write(data)
	if _, e = readDetailSheet(path, m); e == nil {
		t.Fatal("unverified dimension")
	}
}

func TestExportEdges(t *testing.T) {
	const p = "9000000000000000001"
	const a = "123456"
	const d = "2026-04-20"
	task := detailTask{Kind: "pairs", Start: d, End: d, ProjectIDs: []string{p, "12347"}}
	basis := detailSheet{Start: d, End: d, Kind: "video", Account: a, Count: 1, Metric: "转化数", Rows: []detailLine{{Day: d, ObjectID: "10101", Cents: 200, Impressions: 30}}}
	split := detailSheet{Start: d, End: d, Kind: "joined", Account: a, Count: 2, Metric: basis.Metric, Rows: []detailLine{
		{Day: d, PlanID: p, MaterialID: "10101", Cents: 110, Impressions: 10},
		{Day: d, PlanID: "12345", MaterialID: "10101", Cents: 90, Impressions: 20},
	}}
	raw, problem := exportPayload(task, a, split, basis)
	var result struct {
		Verified     bool
		Dimension    string
		Rows, Videos []detailLine
	}
	if problem != "" || json.Unmarshal(raw, &result) != nil || !result.Verified || result.Dimension != "项目ID" || len(result.Rows) != 1 || result.Rows[0].PlanID != p || len(result.Videos) != 1 || result.Videos[0].Cents != 200 {
		t.Fatal(problem, result)
	}
	if _, why := exportPayload(task, "123457", split, basis); why != "identity" {
		t.Fatal(why)
	}
	split.Rows[1].Impressions++
	if _, why := exportPayload(task, a, split, basis); why != "totals" {
		t.Fatal("must check unrequested projects too", why)
	}
	split.Rows[1].MaterialID = "10102"
	if _, why := exportPayload(task, a, split, basis); why != "daily" {
		t.Fatal(why)
	}
}
