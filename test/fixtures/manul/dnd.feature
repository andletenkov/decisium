@bug:153 @url:http://127.0.0.1:4791/dnd.html
Feature: HTML5 and pointer drag and drop

  Scenario: Drag cards and a knob
    When I try to drag "Write report" onto "Locked"
    Then I should see "drag ended without drop"
    And I should not see "locked accepted"
    When I drag "Write report" onto "Done"
    Then I should see "moved card1 to done"
    When I drag the "Slider knob" onto the "Pointer target"
    Then I should see "pointer drop ok"
