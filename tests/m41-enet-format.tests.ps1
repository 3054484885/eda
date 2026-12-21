# Offline: load the predicate without invoking the GUI driver.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/project-env.ps1')
. (Join-Path $PSScriptRoot '../scripts/m41-visible-menu-driver.ps1')
function New-Rect($X,$Y,$Width,[bool]$IsEmpty=$false) {
    [pscustomobject]@{X=$X;Y=$Y;Right=($X+$Width);IsEmpty=$IsEmpty}
}
$label=New-Rect 408 249 52
$row=New-Rect 537 247 149
$option=New-Rect 829 485 149
$format='嘉立创EDA(专业版)(.enet)'
$tests=@(
    @{Name='observed default identified as row value'; Expect=$true; Actual=(Test-M41EnetDropdownValue 'Allegro(.tel)' 'ControlType.Text' $row $label)}
    @{Name='default rejected as ENET selection'; Expect=$false; Actual=(Test-M41EnetDropdownValue 'Allegro(.tel)' 'ControlType.Text' $row $label -RequireEnet)}
    @{Name='exact ENET selected on row'; Expect=$true; Actual=(Test-M41EnetDropdownValue $format 'ControlType.Text' $row $label -RequireEnet)}
    @{Name='dropdown item is not selected value'; Expect=$false; Actual=(Test-M41EnetDropdownValue $format 'ControlType.Text' $option $label -RequireEnet)}
    @{Name='radio is not the observed control'; Expect=$false; Actual=(Test-M41EnetDropdownValue $format 'ControlType.RadioButton' $row $label -RequireEnet)}
    @{Name='partial name rejected'; Expect=$false; Actual=(Test-M41EnetDropdownValue '(.enet)' 'ControlType.Text' $row $label -RequireEnet)}
    @{Name='off-row text rejected'; Expect=$false; Actual=(Test-M41EnetDropdownValue $format 'ControlType.Text' (New-Rect 537 257 149) $label -RequireEnet)}
    @{Name='empty rectangle rejected'; Expect=$false; Actual=(Test-M41EnetDropdownValue $format 'ControlType.Text' (New-Rect 537 247 149 $true) $label -RequireEnet)}
    @{Name='left-side text rejected'; Expect=$false; Actual=(Test-M41EnetDropdownValue $format 'ControlType.Text' (New-Rect 408 247 149) $label -RequireEnet)}
)
foreach($case in $tests){if($case.Actual -cne $case.Expect){throw "Failed: $($case.Name)"}}
Write-Output "ENET format: $($tests.Count) offline cases passed"
