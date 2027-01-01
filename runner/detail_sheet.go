package main

import (
	"archive/zip"
	"encoding/xml"
	"errors"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var errDetailFile = errors.New("明细文件与当前报表不一致")

type detailSheet struct {
	Account, Kind, Start, End, Metric, Error string
	Count                                    int
	Totals                                   []int64
	Rows                                     []detailLine
}
type detailLine struct {
	Day         string `json:"day"`
	PlanID      string `json:"planId,omitempty"`
	Bucket      string `json:"bucket,omitempty"`
	MaterialID  string `json:"materialId,omitempty"`
	ObjectID    string `json:"objectId,omitempty"`
	Name        string `json:"name,omitempty"`
	Cents       int64  `json:"cents"`
	Impressions int64  `json:"impressions"`
	Clicks      int64  `json:"clicks"`
	Conversions int64  `json:"conversions"`
}
type sheetCell struct {
	Ref     string  `xml:"r,attr"`
	Type    string  `xml:"t,attr"`
	Value   string  `xml:"v"`
	Formula *string `xml:"f"`
}

var groupedNumber = regexp.MustCompile(`^(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]{1,2})?$`)

func detailNumber(value string, money bool) (int64, bool) {
	value = strings.TrimSpace(value)
	if !groupedNumber.MatchString(value) {
		return 0, false
	}
	whole, frac, dot := strings.Cut(strings.ReplaceAll(value, ",", ""), ".")
	if !money && dot {
		return 0, false
	}
	if money {
		whole += (frac + "00")[:2]
	}
	n, e := strconv.ParseInt(whole, 10, 64)
	return n, e == nil && n <= 9007199254740991
}
func labelForColumn(index int) string {
	label := ""
	for n := index + 1; n > 0; n = (n - 1) / 26 {
		label = string(rune('A'+(n-1)%26)) + label
	}
	return label
}

// Read the standard report's single raw worksheet, never a rendered or
// recalculated spreadsheet. In particular, numeric IDs lose precision.
func readDetailSheet(path string, meta detailSheet) ([]detailLine, error) {
	bad := errDetailFile
	if meta.Count < 1 || meta.Count > 30000 || len(meta.Totals) != 4 || !valid.MatchString(meta.Account) ||
		(meta.Metric != "线索留资数(计费时间)" && meta.Metric != "转化数") {
		return nil, bad
	}
	hours, video := meta.Kind == "hours", meta.Kind == "video"
	if !hours && !video && meta.Kind != "joined" {
		return nil, bad
	}
	z, e := zip.OpenReader(path)
	if e != nil {
		return nil, bad
	}
	defer z.Close()
	var sheet *zip.File
	for _, f := range z.File {
		if strings.HasPrefix(f.Name, "xl/worksheets/") && strings.HasSuffix(f.Name, ".xml") {
			if sheet != nil || f.Name != "xl/worksheets/sheet1.xml" || f.UncompressedSize64 > 48<<20 {
				return nil, bad
			}
			sheet = f
		}
	}
	if sheet == nil {
		return nil, bad
	}
	file, e := sheet.Open()
	if e != nil {
		return nil, bad
	}
	defer file.Close()
	decoder := xml.NewDecoder(io.LimitReader(file, (48<<20)+1))
	data := false
	number := 0
	cols := map[string]int{}
	source := "日期"
	if hours {
		source = "时间-分时"
	}
	keys := []string{"消耗(元)", "展示次数", "点击次数", meta.Metric}
	sums := [4]int64{}
	rows := make([]detailLine, 0, meta.Count)
	seen := map[string]bool{}
	for {
		token, err := decoder.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, bad
		}
		if end, ok := token.(xml.EndElement); ok && end.Name.Local == "sheetData" {
			data = false
		}
		tag, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		if tag.Name.Local == "sheetData" {
			if data || number > 0 {
				return nil, bad
			}
			data = true
			continue
		}
		if tag.Name.Local != "row" {
			continue
		}
		var line struct {
			N     int         `xml:"r,attr"`
			Cells []sheetCell `xml:"c"`
		}
		number++
		if !data || number > meta.Count+2 || decoder.DecodeElement(&line, &tag) != nil || line.N != number || len(line.Cells) > 64 {
			return nil, bad
		}
		for i, c := range line.Cells {
			if c.Ref != labelForColumn(i)+strconv.Itoa(number) || c.Formula != nil || (c.Type != "str" && c.Type != "n" && c.Type != "") {
				return nil, bad
			}
			if number == 1 {
				k := strings.NewReplacer("（", "(", "）", ")", " ", "").Replace(strings.TrimSpace(c.Value))
				if _, exists := cols[k]; exists || k == "" {
					return nil, bad
				}
				cols[k] = i
			}
		}
		if number == 1 {
			_, plan := cols["项目ID"]
			_, material := cols["素材ID"]
			if plan == video || material == hours {
				return nil, bad
			}
			continue
		}
		if len(line.Cells) != len(cols) {
			return nil, bad
		}
		text := func(name string) string {
			if i, found := cols[name]; found && line.Cells[i].Type == "str" {
				return strings.TrimSpace(line.Cells[i].Value)
			}
			return ""
		}
		values := [4]int64{}
		for k, name := range keys {
			i, found := cols[name]
			if !found {
				return nil, bad
			}
			v, ok := detailNumber(line.Cells[i].Value, k == 0)
			if !ok {
				return nil, bad
			}
			if number == 2 {
				if v != meta.Totals[k] {
					return nil, bad
				}
			} else {
				if v > 9007199254740991-sums[k] {
					return nil, bad
				}
				sums[k] += v
			}
			values[k] = v
		}
		if number == 2 {
			continue
		}
		stamp := text(source)
		layout := time.DateOnly
		if hours {
			layout += " 15:04"
		}
		d, e := time.Parse(layout, stamp)
		if e != nil || d.Format(layout) != stamp || d.Minute() != 0 {
			return nil, bad
		}
		day := d.Format(time.DateOnly)
		if day < meta.Start || day > meta.End {
			return nil, bad
		}
		r := detailLine{Day: day, Cents: values[0], Impressions: values[1], Clicks: values[2], Conversions: values[3]}
		if !video {
			r.PlanID = text("项目ID")
			if !valid.MatchString(r.PlanID) {
				return nil, bad
			}
		}
		if hours {
			r.Bucket = d.Format("15")
		} else {
			id := text("素材ID")
			if !valid.MatchString(id) {
				return nil, bad
			}
			if video {
				r.ObjectID = id
				r.Name = text("素材名称")
			} else {
				r.MaterialID = id
			}
		}
		key := stamp + "/" + r.PlanID + "/" + r.MaterialID + "/" + r.ObjectID
		if seen[key] {
			return nil, bad
		}
		seen[key] = true
		rows = append(rows, r)
	}
	if data || len(rows) != meta.Count || !matchDetailTotals(meta, sums) {
		return nil, bad
	}
	return rows, nil
}

func matchDetailTotals(meta detailSheet, sums [4]int64) bool {
	if len(meta.Totals) != 4 {
		return false
	}
	for i, sum := range sums {
		if meta.Totals[i] < 0 || meta.Totals[i] > 9007199254740991 {
			return false
		}
		delta := sum - meta.Totals[i]
		limit := int64(0)
		if i == 0 {
			limit = int64(meta.Count / 2)
		}
		if delta > limit || delta < -limit {
			return false
		}
	}
	return true
}
